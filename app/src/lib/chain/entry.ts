import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { walletOf, type ChainSigner } from "@/games/block-puzzle/chain";
import { signatureOf } from "@/games/block-puzzle/tx";
import { type DemoError, ensureSol, type GetToken } from "./demo-client";
import { ageIsStored, requireStoredAge, stopForAge } from "./age-client";
import { getChain } from "./client";
import { MIN_SOL_LAMPORTS } from "./config";
import { sendAfterLast, type Sending } from "./last-sent";
import { ENTRIES_CLOSED, ENTRIES_UNCONFIRMED } from "./entries-closed";
import { SponsorError, assignedSend, entriesStatus, sponsorStatus, sponsoredSendBuilt, type SponsorHint } from "./sponsor-client";

let relayerCache: { key: PublicKey | null; at: number } | null = null;

/** The relayer's key, or null when free transactions are paused or unreachable. Cached for a minute. */
export async function relayerKey(): Promise<PublicKey | null> {
  if (relayerCache && Date.now() - relayerCache.at < 60_000) return relayerCache.key;
  let key: PublicKey | null = null;
  try {
    const s = await sponsorStatus();
    key = s.paused ? null : new PublicKey(s.relayer);
  } catch {
    key = null;
  }
  relayerCache = { key, at: Date.now() };
  return key;
}

/** Whether entries are closed, as the app's server last said it, and when. Only an answer is kept: never an outage. */
let entriesCache: { closed: boolean; at: number } | null = null;
/** An answer this old is still good for a sponsored entry: the server checks the switch again when it builds and when it sends. */
const ENTRIES_TTL_MS = 60_000;
/** Before a transaction the Player pays for, which no server sees, the answer must be this recent. */
const SELF_PAY_ENTRIES_MS = 5_000;

/**
 * Goes ahead only when the app's server has said, within `maxAgeMs`, that entries are open. Otherwise it throws and nothing
 * is sent: closed for a release, or not confirmed (the server did not answer: the page fails closed, also for a Player who
 * would pay the fee).
 */
async function admission(maxAgeMs = ENTRIES_TTL_MS): Promise<void> {
  if (!entriesCache || Date.now() - entriesCache.at >= maxAgeMs) {
    entriesCache = null;
    try {
      entriesCache = { closed: (await entriesStatus()).closed, at: Date.now() };
    } catch {
      throw new Error(ENTRIES_UNCONFIRMED);
    }
  }
  if (entriesCache.closed) throw new Error(ENTRIES_CLOSED);
}

/** A server step refused because entries closed after the page last looked: forget the answer and say so; no other way is tried. */
function stopIfClosed(e: unknown): void {
  if (!(e instanceof SponsorError) || e.code !== "entries-closed") return;
  entriesCache = null;
  throw new Error(ENTRIES_CLOSED);
}

export const resetRelayerCacheForTest = () => void ((relayerCache = null), (entriesCache = null));

/** Limits the relayer enforces per Account/day: the same instructions may be sent with the Player paying. */
const SELF_PAY_CODES = new Set(["account-limit", "pair-limit", "global-limit", "cost-limit", "too-many-failures", "too-many-cycles", "sponsor-paused", "sponsor-empty"]);
export const mayPayYourself = (e: unknown) => e instanceof SponsorError && (e.selfPay || SELF_PAY_CODES.has(e.code) || e.status === 429);

/**
 * Sends one entry (an open, a join, a boarding). `build(payer)` makes the instructions with `payer` in the slots the relayer
 * may fill; with a relayer the transaction is sponsored, else (or when the relayer refuses for a reason that is not the
 * Player's) the Player pays: wallet SOL is checked first. `sponsorable: false` skips the relayer (shapes its allow-list
 * does not know).
 *
 * Nothing is sent unless the app's server has said entries are open (`admission`): once before anything is built, and, for a
 * transaction the Player pays for, with an answer at most `SELF_PAY_ENTRIES_MS` old at the moment the page hands it to the
 * network, after any wait for SOL, for a table or for the wallet. A transaction already handed over is not recalled. So while the app's server cannot be reached a Player cannot enter
 * even with their own SOL; a sponsor that is only paused, empty or failing does not close entries. Exits, refunds and claims
 * do not come through here.
 *
 * It is sent only once this wallet's last entry has an outcome (`sendAfterLast`): that one took Gemas, and may still land after
 * its page was reloaded.
 *
 * An entry also needs the Account's stored 18+ confirmation: the sponsor checks it for what it builds, and the page asks the
 * server before a transaction the Player pays for. Without it this throws `AgeRequiredError`, and the page asks the Player.
 */
export function sendEntryTx(signer: ChainSigner, getToken: GetToken, build: BuildEntry, opts: EntryOptions = {}): Promise<SentEntry> {
  return sendAfterLast({ move: "entry", match: opts.match }, walletOf(signer).toBase58(), (last) => sendEntry(signer, getToken, build, opts, last));
}

type BuildEntry = (payer: PublicKey, sponsored: boolean) => Promise<TransactionInstruction[]>;
interface EntryOptions {
  sponsorable?: boolean;
  assign?: boolean;
  /** Outside entry: the wallet vouches, not the login alone. */
  entry?: boolean;
  /** Who signs and pays when the relayer cannot: the wallet (with the seat key). Defaults to `signer`. */
  selfPay?: ChainSigner;
  /** What the sponsor needs beside the instructions. */
  hint?: SponsorHint;
  /** The key of the Match it goes into. */
  match?: string;
}
interface SentEntry {
  sig: string;
  sponsored: boolean;
  /** The join travelled without its table: ask for it once it confirms. */
  table: boolean;
}

async function sendEntry(signer: ChainSigner, getToken: GetToken, build: BuildEntry, opts: EntryOptions, last: Sending): Promise<SentEntry> {
  await admission();
  const relayer = opts.sponsorable === false ? null : await relayerKey();
  if (relayer && signer.signSerialized) {
    try {
      const sent = await sponsoredSendBuilt(signer, getToken, await build(relayer, true), { entry: opts.entry !== false, hint: opts.hint, beforeSend: last.before });
      ageIsStored(signer);
      return { sig: sent.sig, sponsored: true, table: sent.table };
    } catch (e) {
      if (e instanceof SponsorError) last.unsent();
      stopIfClosed(e);
      stopForAge(e);
      if (!mayPayYourself(e)) throw e;
    }
  }
  // The server sees nothing of a transaction the Player pays for, so the page confirms again: here, before it asks for SOL
  // or builds anything, and once more at each point below where the transaction is about to leave (`stillOpen`).
  const stillOpen = () => admission(SELF_PAY_ENTRIES_MS);
  const payerSigner = opts.selfPay ?? signer;
  await requireStoredAge(payerSigner, getToken);
  await stillOpen();
  await ensureSol(payerSigner, getToken, MIN_SOL_LAMPORTS).catch((e: DemoError) => {
    if (e.code !== "error") throw e;
  });
  const own = await build(payerSigner.publicKey, false);
  // A join the Player pays for still arrives assigned when the server can; otherwise it travels alone and the keeper assigns.
  if (opts.assign) {
    try {
      // Inside the send: after the funding wait, the assignment route's answer and the wallet's signature.
      const send = async (signed: Uint8Array, lastValid?: number) => {
        await stillOpen();
        await last.before({ sig: signatureOf(signed), lastValid });
        return getChain().sendSignedRaw(signed, lastValid);
      };
      return { sig: await assignedSend(payerSigner, getToken, own, send), sponsored: false, table: false };
    } catch (e) {
      stopIfClosed(e);
      stopForAge(e);
      if (!(e instanceof SponsorError)) throw e;
    }
  }
  await stillOpen();
  return { sig: await getChain().sendBase(payerSigner, own, (sig, lastValid) => last.before({ sig, lastValid })), sponsored: false, table: !!opts.assign };
}

// ---- Match refs ------------------------------------------------------------------------------

/** A Match: the opener's Account and the opener's counter value. */
export interface MatchRef {
  opener: PublicKey;
  n: bigint;
}
