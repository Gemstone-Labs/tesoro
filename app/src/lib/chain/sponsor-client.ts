import { VersionedMessage, VersionedTransaction, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { walletOf, type ChainSigner } from "@/games/block-puzzle/chain";
import { SETTLE_LIMIT_MS, SendUnclearError, TxExpiredError, TxFailedError, type TxOutcome } from "@/games/block-puzzle/tx";
import { assertSeatMay } from "@/lib/seat/seat-scope";
import type { GetToken } from "./demo-client";
import { UNCONFIRMED } from "../errors";
import { ANSWER_LIMIT_MS, CONFIRM_LIMIT_MS, fetchInTime } from "../time-limit";
import { newNonce, signedMessage } from "./signed-request";

/**
 * Client side of the relayer (app/src/app/api/sponsor): the instructions we want paid go to the server, which checks
 * them against its allow-list and sends back a transaction message it built. The wallet signs that message and the
 * server adds its fee-payer signature and sends it. The instructions must name the relayer where they take a `payer`
 * or `caller` (see `sponsorStatus().relayer`); everything else is the Player's own.
 */
export class SponsorError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    /** The server says it never sent the transaction it was given. */
    readonly unsent = false,
  ) {
    super(message);
  }
  /** The server cannot pay right now (paused, floor reached, empty): the Player may send the same instructions and pay the fee. */
  get selfPay(): boolean {
    return this.code === "sponsor-paused" || this.code === "sponsor-empty" || this.code === "setup-already-funded" || this.code === "no-delivery-fee" || this.code === "bridge-send-limit";
  }
}

/** A transaction the server built, without the Player's signature: enough to ask what became of it, and no use to anyone for sending it. */
export interface SentCopy {
  tx: string;
  meta: string;
  mac: string;
}

/**
 * The server was asked to send this transaction and did not say it never went out: it landed, failed on chain, or may still
 * land. Not a `SponsorError`, so no fallback takes it for a refusal and pays for a second copy.
 */
export class SponsorSentError extends SendUnclearError {
  constructor(
    message: string,
    readonly sent: SentCopy,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** Reads the Privy identity token (set by the sign-in provider). The token-only entry step sends it to show the wallet is the user's. */
let identityTokenGetter: (() => Promise<string | null>) | null = null;
export const setIdentityTokenGetter = (get: (() => Promise<string | null>) | null) => {
  identityTokenGetter = get;
};

/** The Privy identity token, or null without one (signed out, or no sign-in provider). */
export const readIdentityToken = (): Promise<string | null> => (identityTokenGetter ? identityTokenGetter().catch(() => null) : Promise.resolve(null));

/** The app the routes live on: empty in the browser (same origin); a script outside the page (the rehearsal bots) names it. */
let origin = "";
export const setSponsorOrigin = (value: string) => {
  origin = value;
};

async function post<T>(path: string, body: unknown, token: string | null, identity: string | null = null, limitMs = ANSWER_LIMIT_MS): Promise<T> {
  const res = await fetchInTime(origin + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(identity ? { "privy-id-token": identity } : {}) },
    body: JSON.stringify(body),
  }, limitMs);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new SponsorError(json.error ?? `Free transactions failed (${res.status})`, json.code ?? "error", res.status, json.sent === false);
  return json as T;
}

export interface SponsorStatus {
  relayer: string;
  paused: boolean;
  low: boolean;
  /** Entries are closed for a release (the page asks `entriesStatus`, which needs nothing of the sponsor). */
  closed?: boolean;
  /** Address lookup tables the server compiles with: a page sizes a chunk against the same ones. */
  tables?: string[];
}

export async function sponsorStatus(): Promise<SponsorStatus> {
  const res = await fetchInTime(origin + "/api/sponsor");
  if (!res.ok) throw new SponsorError("Free transactions are unavailable.", "error", res.status);
  return (await res.json()) as SponsorStatus;
}

/**
 * Whether entries are closed for a release, from the route that reads only the switch. Throws when the server does not
 * answer or answers without saying: the caller then opens nothing.
 */
export async function entriesStatus(): Promise<{ closed: boolean }> {
  const res = await fetchInTime(origin + "/api/sponsor/entries", { cache: "no-store" });
  if (!res.ok) throw new SponsorError("Tesoro could not be reached.", "error", res.status);
  const json = (await res.json().catch(() => ({}))) as { closed?: unknown };
  if (typeof json.closed !== "boolean") throw new SponsorError("Tesoro could not be reached.", "error", res.status);
  return { closed: json.closed };
}

export interface SponsorBuild {
  message: string;
  meta: string;
  mac: string;
  /** A join built without its table assignment (it did not fit, or none was free): ask for the table once the join confirms (`requestTable`). */
  table?: boolean;
}

const bytesOf = (b64text: string) => Uint8Array.from(atob(b64text), (c) => c.charCodeAt(0));

/**
 * What the sponsor cannot read from the instructions alone, sent beside them in the intent (signed with it when the wallet
 * signs). `offer`: the Offer of the Backing Ticket a step stages, so the sponsor can check the asking Player is its Requester.
 */
export interface SponsorHint {
  offer?: PublicKey;
}

const intentOf = (ixs: TransactionInstruction[], hint: SponsorHint = {}) =>
  JSON.stringify({
    ixs: ixs.map((ix) => ({
      program: ix.programId.toBase58(),
      keys: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), signer: k.isSigner, writable: k.isWritable })),
      data: btoa(String.fromCharCode(...ix.data)),
    })),
    ...(hint.offer ? { offer: hint.offer.toBase58() } : {}),
  });

/**
 * The signed request both build routes take: the instructions as JSON, signed by the wallet. A seat key signs for its wallet
 * instead: `address` stays the wallet, `signer` is the key and `match` the Match it plays; only a Match's finish steps are
 * ever asked of the server this way.
 */
async function signedIntent(signer: ChainSigner, step: string, ixs: TransactionInstruction[], hint: SponsorHint = {}) {
  const intent = intentOf(ixs, hint);
  const address = walletOf(signer).toBase58();
  const ts = Date.now();
  const nonce = newNonce();
  if (signer.seatMatch) {
    assertSeatMay(ixs);
    const match = signer.seatMatch.toBase58();
    const key = signer.publicKey.toBase58();
    const signature = await signer.signMessage(new TextEncoder().encode(signedMessage("tesoro-sponsor", step, address, ts, nonce, { intent, match }, key)));
    return { step, address, signer: key, match, ts, nonce, signature: b64(signature), intent };
  }
  const signature = await signer.signMessage(new TextEncoder().encode(signedMessage("tesoro-sponsor", step, address, ts, nonce, { intent })));
  return { step, address, ts, nonce, signature: b64(signature), intent };
}

/** The request of the token-only `entry` step: no wallet signature, the Privy login (and identity token) vouch for it. */
function entryIntent(signer: ChainSigner, ixs: TransactionInstruction[], hint: SponsorHint = {}) {
  return { step: "entry", address: walletOf(signer).toBase58(), ts: Date.now(), nonce: newNonce(), intent: intentOf(ixs, hint) };
}

/** Asks the server to build the message for `ixs` (the signer authenticates the request). */
export async function sponsorBuild(signer: ChainSigner, getToken: GetToken, ixs: TransactionInstruction[], hint: SponsorHint = {}): Promise<SponsorBuild> {
  const body = await signedIntent(signer, "build", ixs, hint);
  const token = await getToken().catch(() => null);
  return post<SponsorBuild>("/api/sponsor/build", body, token);
}

/** The server turned the login-only entry down (identity tokens are off, or the wallet is not the user's): the wallet vouches instead. */
const entryRefused = (e: unknown): boolean => e instanceof SponsorError && (e.code === "wallet-not-yours" || e.code === "signed-out" || e.code === "bad-request");
let entryTokenOff = 0;
const ENTRY_TOKEN_RETRY_MS = 5 * 60_000;
/** Test hook: forget that the login-only entry was refused. */
export const resetEntryTokenState = () => {
  entryTokenOff = 0;
};

/**
 * Builds an entry (open, join, Ticket steps, grows) vouched for by the Privy login alone, so the wallet signs only the
 * transaction. When the server refuses (identity tokens are not on in the Privy dashboard) the wallet-signed `build` is used,
 * and that is remembered for a few minutes so the following steps do not ask twice.
 */
export async function sponsorBuildEntry(signer: ChainSigner, getToken: GetToken, ixs: TransactionInstruction[], now = Date.now(), hint: SponsorHint = {}): Promise<SponsorBuild> {
  if (now - entryTokenOff > ENTRY_TOKEN_RETRY_MS) {
    const [token, identity] = await Promise.all([getToken().catch(() => null), identityTokenGetter ? identityTokenGetter().catch(() => null) : null]);
    // with no sign-in provider (the local dev wallet) there is neither token: the dev server accepts that, production refuses and the wallet vouches
    if (!identityTokenGetter || (token && identity)) {
      try {
        return await post<SponsorBuild>("/api/sponsor/build", entryIntent(signer, ixs, hint), token, identity);
      } catch (e) {
        if (!entryRefused(e)) throw e;
        entryTokenOff = now;
      }
    }
  }
  return sponsorBuild(signer, getToken, ixs, hint);
}

const unsignedTx = (built: SponsorBuild) => new VersionedTransaction(VersionedMessage.deserialize(bytesOf(built.message))).serialize();
const sentCopy = (built: SponsorBuild): SentCopy => ({ tx: b64(unsignedTx(built)), meta: built.meta, mac: built.mac });

/** Adds this wallet's signature to a built message. Returns the serialized transaction, base64. */
export async function sponsorSign(signer: ChainSigner, built: SponsorBuild): Promise<string> {
  if (!signer.signSerialized) throw new SponsorError("This wallet cannot take part in free transactions.", "unsupported-wallet", 400);
  const message = VersionedMessage.deserialize(bytesOf(built.message));
  const unsigned = unsignedTx(built);
  const needsPlayer = message.staticAccountKeys.slice(1, message.header.numRequiredSignatures).some((k) => k.equals(signer.publicKey));
  return b64(needsPlayer ? await signer.signSerialized(unsigned) : unsigned);
}

/**
 * Sends a signed transaction. The server checks the signatures and the MAC, adds the fee payer's and sends. Throws a
 * `SponsorError` only when the server says it was never sent; anything else, no answer included, is a `SponsorSentError`.
 */
export async function sponsorSubmit(tx: string, built: SponsorBuild): Promise<string> {
  try {
    return (await post<{ signature: string }>("/api/sponsor/submit", { tx, meta: built.meta, mac: built.mac }, null, null, CONFIRM_LIMIT_MS)).signature;
  } catch (e) {
    if (e instanceof SponsorError && e.unsent) throw e;
    throw new SponsorSentError(e instanceof SponsorError && e.code === "chain" ? e.message : UNCONFIRMED, sentCopy(built), { cause: e });
  }
}

/** What the server knows of a transaction it was asked to send: its signature once it is on chain, and the chain's error when it failed there. */
export interface SentOutcome {
  outcome: TxOutcome;
  signature?: string;
  error?: string;
}

const OUTCOME_GAP_MS = 3_000;

/** Asks what became of a sent transaction until the server knows, for at most `waitMs`; "unknown" when it never does. It sends nothing. */
export async function sentOutcome(sent: SentCopy, waitMs = SETTLE_LIMIT_MS): Promise<SentOutcome> {
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    const got = await post<SentOutcome>("/api/sponsor/outcome", sent, null).catch((x: unknown) => x);
    if (got instanceof SponsorError && got.status < 500 && got.status !== 429) break;
    const { outcome, signature, error } = got as Partial<SentOutcome>;
    if (outcome === "failed" || outcome === "expired" || (outcome === "landed" && signature)) return { outcome, signature, error };
    await new Promise((r) => setTimeout(r, OUTCOME_GAP_MS));
  }
  return { outcome: "unknown" };
}

/**
 * Waits for a sponsored send to have an outcome (`sponsoredSend` does it). Resolves with the signature when it landed, also when the answer was slow or
 * lost. Throws the `SponsorError` of a transaction that was never sent, and for one that was: `TxFailedError` when it failed on chain,
 * `TxExpiredError` when it never landed, or, when nobody can say, a `SponsorSentError` that tells the Player to check first. It never sends anything.
 */
async function settled(sending: Promise<string>): Promise<string> {
  try {
    return await sending;
  } catch (e) {
    if (!(e instanceof SponsorSentError)) throw e;
    const { outcome, signature = "", error } = await sentOutcome(e.sent);
    if (outcome === "landed") return signature;
    if (outcome === "failed") throw new TxFailedError(signature, JSON.parse(error ?? "null"));
    if (outcome === "expired") throw new TxExpiredError(undefined, { cause: e });
    throw new SponsorSentError(UNCONFIRMED, e.sent, { cause: e });
  }
}

interface SendOptions {
  entry?: boolean;
  hint?: SponsorHint;
  /** Called once the wallet has signed, just before the server is asked to send. Nothing is sent when it throws. */
  beforeSend?(sent: SentCopy): Promise<void>;
  /**
   * Set for a step that takes nothing from the Player and that the chain takes only once: an unclear send is thrown at once as a
   * `SponsorSentError`, and the caller reads the chain again instead of waiting for its outcome.
   */
  leaveUnclear?: boolean;
}

/**
 * Sends `ixs` with the relayer paying the fee and waits for the outcome (`settled`). Resolves with the signature. Throws SponsorError
 * when nothing was sent (`selfPay` says to pay instead), and what `settled` throws when something was.
 */
export async function sponsoredSend(signer: ChainSigner, getToken: GetToken, ixs: TransactionInstruction[], opts: SendOptions = {}): Promise<string> {
  return (await sponsoredSendBuilt(signer, getToken, ixs, opts)).sig;
}

/** `sponsoredSend` that also says whether the join travelled without its table (`requestTable` then follows). */
export async function sponsoredSendBuilt(signer: ChainSigner, getToken: GetToken, ixs: TransactionInstruction[], opts: SendOptions = {}): Promise<{ sig: string; table: boolean }> {
  if (!signer.signSerialized) throw new SponsorError("This wallet cannot take part in free transactions.", "unsupported-wallet", 400);
  const built = opts.entry ? await sponsorBuildEntry(signer, getToken, ixs, Date.now(), opts.hint) : await sponsorBuild(signer, getToken, ixs, opts.hint);
  const signed = await sponsorSign(signer, built);
  await opts.beforeSend?.(sentCopy(built));
  const sending = sponsorSubmit(signed, built);
  return { sig: await (opts.leaveUnclear ? sending : settled(sending)), table: !!built.table };
}

/**
 * Sends a `join_match` the wallet pays for, with the Match's table assigned in the same transaction: the server adds the
 * assignment and signs it as the Table operator, the wallet signs and sends. Throws SponsorError when it cannot (no free
 * table, no operator configured, a wallet that cannot sign serialized transactions): the caller then sends the join alone.
 */
export async function assignedSend(signer: ChainSigner, getToken: GetToken, ixs: TransactionInstruction[], send: (signed: Uint8Array, lastValidBlockHeight?: number) => Promise<string>, now = Date.now()): Promise<string> {
  if (!signer.signSerialized) throw new SponsorError("This wallet cannot take part in table assignment.", "unsupported-wallet", 400);
  const token = await getToken().catch(() => null);
  const identity = identityTokenGetter ? await identityTokenGetter().catch(() => null) : null;
  type Assigned = { tx: string; meta: string; mac: string; lastValid?: number };
  let built: Assigned | null = null;
  if ((!identityTokenGetter || (token && identity)) && now - entryTokenOff > ENTRY_TOKEN_RETRY_MS) {
    try {
      built = await post("/api/sponsor/assign", entryIntent(signer, ixs), token, identity);
    } catch (e) {
      if (!entryRefused(e)) throw e;
      entryTokenOff = now;
    }
  }
  const { tx, meta, mac, lastValid } = built ?? (await post<Assigned>("/api/sponsor/assign", await signedIntent(signer, "assign", ixs), token));
  const signed = await signer.signSerialized(bytesOf(tx));
  try {
    const signature = await send(signed, lastValid);
    void confirmAssignment(meta, mac);
    return signature;
  } catch (e) {
    // It may be on chain, with its table: the server looks for itself.
    if (e instanceof SendUnclearError) void confirmAssignment(meta, mac);
    throw e;
  }
}

/** Tells the server the join went out so it can claim the table once the Assignment is on base; it asks a few times, and never fails the join. */
async function confirmAssignment(meta: string, mac: string): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 3_000));
    // A lost reply or a server that could not write it down: ask again.
    const answer = await post<{ confirmed: boolean }>("/api/sponsor/assign/confirm", { meta, mac }, null).catch(() => null);
    if (answer?.confirmed) return;
  }
}

/**
 * Asks for the table of a Match whose join went out without one (`Built.table`, or the keeper is off): signed by the wallet or by
 * the Match's seat key. The server builds the operator's assignment alone and the relayer sends it. Retries while the join is
 * still confirming, no table is free or the opener is away; resolves true once assigned (or already assigned).
 */
export async function requestTable(signer: ChainSigner, getToken: GetToken, match: PublicKey, tries = 10, waitMs = 2_000): Promise<boolean> {
  const address = walletOf(signer).toBase58();
  for (let i = 0; i < tries; i++) {
    const ts = Date.now();
    const nonce = newNonce();
    const seatKey = signer.seatMatch ? signer.publicKey.toBase58() : undefined;
    const signature = b64(await signer.signMessage(new TextEncoder().encode(signedMessage("tesoro-sponsor", "table", address, ts, nonce, { match: match.toBase58() }, seatKey))));
    const body = { step: "table", address, ...(seatKey ? { signer: seatKey } : {}), match: match.toBase58(), ts, nonce, signature };
    try {
      const built = await post<SponsorBuild>("/api/sponsor/build", body, await getToken().catch(() => null));
      const sig = await sponsorSubmit(await sponsorSign(signer, built), built);
      void confirmAssignment(built.meta, built.mac);
      return sig.length > 0;
    } catch (e) {
      if (e instanceof SponsorError && e.code === "assigned") return true;
      // A lost reply is asked again too: the server never assigns a second table, and says so when the first request got there.
      if (!(e instanceof SponsorSentError) && !(e instanceof SponsorError && ["no-table", "join-pending", "opener-absent"].includes(e.code))) throw e;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  return false;
}
