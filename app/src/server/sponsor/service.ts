/**
 * The relayer's sponsored transactions. A Player's wallet asks for the instructions it wants paid; this module accepts
 * them against the allow-list (./rules), checks the quota (./policy), and builds the transaction itself: it adds the
 * compute budget, sets the relayer as fee payer and compiles the message. It never signs a transaction a client built:
 * the Player signs the message we built and sends it back with our MAC, and we sign (only) after the bytes match. The quota
 * is taken then, so a build that is never sent uses up none of it.
 *
 * Exits are not limited and not paused: the pages count on it, so that no pause keeps a Player's money in. Everything else stops
 * while paused. Profile saves are limited in number and by what they cost. Admissions hold a completion reserve for the exits they make possible.
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  type AccountMeta,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedMessage,
  VersionedTransaction,
  type BlockhashWithExpiryBlockHeight,
} from "@solana/web3.js";
import { lookUpTx, type StatusReader } from "@/games/block-puzzle/tx";
import { freshKeys, type PresenceStore } from "../presence/lease";
import { TABLE_WAIT_SECS, tableRefundBy } from "@/lib/chain/match-status";
import { coreInstructionsOf } from "../open-match/core-ix";
import type { RawTx } from "../history/webhook";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { BN, BorshInstructionCoder, type Idl } from "@coral-xyz/anchor";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { accountPda, configPda, pairPda, poolPda, protectionsPda, shardOf, shardPda, tournamentPda, txpRecordPda } from "@/lib/chain/core/pdas";
import { decodeAccount, decodeConfig, decodeMatch, type CoreConfig, type CoreMatch } from "@/lib/chain/core/state";
import { TOKEN_PROGRAM_ID, ataOf } from "@/lib/chain/core/token";
import { gameRecordPda } from "@/lib/chain/game-record";
import { GAME_IDS, gameOfProgram } from "@/lib/chain/games";
import { HIDDEN_GAMES } from "@/lib/games";
import type { GameId } from "@/lib/mock/types";
import { DemoHttpError } from "../request-auth";
import type { SentOutcome } from "@/lib/chain/sponsor-client";
import { carNamesSeatKey, isManySeat, matchNamesSeatKey } from "../seat-keys";
import { TxTooLarge, checkedV0 } from "@/lib/chain/tx-size";
import { admissionFits, admit, checkOnboarding, checkQuota, exitFits, exitsBlocked, rentExitFits, onboardingAlertDue, onboardUserOf, quotaOf, recordCycle, recordFailure, returnTablePlace, sentAlready, settleTablePlace, takeOnboarding, takeTablePlace, type Admission, type Balance, type Limits, type Quota } from "./policy";
import { listingKeys } from "./listed";
import { GAME_UPDATING } from "@/lib/chain/game-listing";
import { ENTRIES_CLOSED } from "@/lib/chain/entries-closed";
import { PURCHASES_CLOSED, PURCHASES_CLOSED_CODE } from "@/lib/chain/purchases-closed";
import { AGE_REQUIRED, AGE_REQUIRED_TEXT, AGE_UNREAD, AGE_UNREAD_TEXT } from "@/lib/age";
import { isAwayAt } from "@/lib/chain/away-plan";
import { CORE_ID, PRIORITY_MICROLAMPORTS, RECEIPT_RENT, SETTLEMENT_RECEIPT_BYTES, RuleError, SIGNATURE_LAMPORTS, coreName, opensOrJoins, planCore, planTransaction, type Ix, type Plan } from "./rules";
import { decodeSeatMark, joinPage, seatMarkPda } from "@/lib/chain/many-seat";
import { loadCar } from "@/lib/chain/many-seat-plan";
import type { Reader } from "@/lib/chain/tx-fit";
import type { UsageStore } from "./store";
import { ChainTransactionFailed } from "./chain-send";
import { completionEffects, completionInput, holdSeeds, recoverCompletions, type CompletionChain, type HoldSeed } from "./completion";
import { holdAdded, releaseClosedHolds, type ClosureReads } from "./closure";
import { TRADING_DUEL_PROGRAM_ID, assignableAsset } from "@/games/trading-duel/chain";
import { enterable } from "@/lib/chain/queue";
import { canAssign, readAssignedTable, sameTable } from "./assign-ix";
import { START_WINDOW_MS, holderFor, joinOf, PlayerBusy, type Assigner, type Assignment, type LeaseRef } from "./assign";

/** The chain did not take a transaction we were given. `unsent`: it never left this server, so a page may send its own copy. */
export class SendFailed extends DemoHttpError {
  constructor(message: string, readonly unsent: boolean) {
    super(502, "chain", message);
  }
}

const HOUR = 3_600_000;
/** How many times a Game step's cost is measured before it is called too expensive (see `checkGameStepSimulation`). */
const GAME_STEP_COST_READINGS = 3;
const DAY = 24 * HOUR;
/** A built message is good for this long (the blockhash lives about 90 s). */
export const BUILD_TTL_MS = 75_000;
/**
 * Who vouches for a build request. `wallet`: the Account's wallet signed it (every instruction is open to it). `token`: only
 * the Privy login did, so only an entry is built (the wallet and the seat key sign the transaction, which `submit` checks).
 * `seat`: the Match's seat key for this Account signed it, for the Match's own finish steps only.
 */
export type BuildAuth = { kind: "wallet" } | { kind: "token" } | { kind: "seat"; signer: PublicKey; match: PublicKey };

/** What a token-only request may build: the entry (and, around a Railcar join, the car's own open and departure check). */
/** The steps that only move a seat's own refund or rent: a seat key keeps vouching for them after its seat was refunded. */
const SEAT_CLEANUP_NAMES = new Set(["refund_many_seat_page", "close_seat_mark", "close_seat_page", "close_many_seat_match"]);
const JOIN_CAR_AT = (coreIdl.instructions.find((i) => i.name === "join_many_seat_match")!.accounts as { name: string }[]).findIndex((a) => a.name === "match_state");
const PAUSED = "Free transactions are paused. You can still play: pay the network fee from your own SOL.";
const ENTRY_NAMES = new Set(["open_match", "join_match", "join_many_seat_match", "open_car", "check_departure"]);
/** What a seat key may ask the sponsor for (by instruction name): a Game's finish steps and the Match's own finish, never a move of value. */
export const SEAT_STEP_NAMES: ReadonlySet<string> = new Set([
  "finalize",
  "refund_untabled",
  "close_assignment",
  "close_match",
  "refund_match",
  "open_tournament",
  // a many-seat car (Railcar): the step-off of the seat, the departure check, the ride's reveal and the refund and close steps
  "step_off_many_seat_match",
  "check_departure",
  "reveal_ride",
  "refund_many_seat_match",
  "refund_many_seat_page",
  "close_seat_mark",
  "close_seat_page",
  "close_many_seat_match",
]);
const JOIN_SEAT_AT = (coreIdl as unknown as { instructions: { name: string; accounts: { name: string }[] }[] }).instructions.find((i) => i.name === "join_match")!.accounts.findIndex((a) => a.name === "seat_signer");

/**
 * Runs work that does not change a sponsor answer: a route hands it `after` so it runs once the response is sent; without one
 * it runs before the answer.
 */
export type Schedule = (work: () => Promise<void>) => void | Promise<void>;
const inline: Schedule = (work) => work();

/** Compute budget `assign_match` adds to a join (LiteSVM 2026-12-14: median 26k to 30k CU, max 44.6k; each missed PDA bump adds 1.5k). */
const ASSIGN_CU = 60_000;

export interface ChainReads extends CompletionChain, StatusReader, Partial<ClosureReads> {
  balance(key: PublicKey): Promise<bigint>;
  account(key: PublicKey): Promise<{ owner: PublicKey; data: Uint8Array } | null>;
  /** Many accounts in one call, at the same commitment as `account`. */
  accounts?(keys: PublicKey[]): Promise<({ owner: PublicKey; data: Uint8Array } | null)[]>;
  rent?(bytes: number): Promise<bigint>;
  latestBlockhash(): Promise<BlockhashWithExpiryBlockHeight>;
  /**
   * Runs `tx` unsigned against the chain as it is now and reports whether it would fail and what `watch` would hold after it.
   * A Game step is built only when this says it would succeed and cost the relayer no more than the fee and the receipt rent.
   */
  simulate?(tx: VersionedTransaction, watch: PublicKey): Promise<{ err: unknown; lamports: bigint | null }>;
  /** Sends and waits for confirmation; throws when the transaction fails. Returns the signature. */
  send(raw: Uint8Array, o?: { failFast?: boolean }): Promise<string>;
}

/** The reads one request's checks share (`Sponsor.reads`). */
export interface Reads {
  account: ChainReads["account"];
  isListed(program: PublicKey): Promise<boolean>;
  /** Starts one read of all `keys` the checks will ask for; each check still reads through `account`. */
  prefetch(keys: PublicKey[]): void;
}

export interface SponsorDeps {
  relayer: Keypair;
  macKey: Buffer;
  store: UsageStore;
  limits: Limits;
  chain: ChainReads;
  /** Whether `program` is a Game in the registry, listed now; its records (`listingKeys`) are read through `read` when given. */
  isListed(program: PublicKey, read?: ChainReads["account"]): Promise<boolean>;
  /**
   * A registered Game whose record is behind its program (someone extended or upgraded it). `behind` says so; `record` sends
   * `refresh_listing` in a transaction of its own, paid by the relayer, and resolves once it is confirmed. Without it such a
   * Game reads as not listed until the keeper records its build.
   */
  build?: { behind(program: PublicKey, read?: ChainReads["account"]): Promise<boolean>; record(program: PublicKey): Promise<void> };
  /** Lookup tables the server trusts for big chunk transactions. */
  lookupTables(): Promise<AddressLookupTableAccount[]>;
  /** The admission switch (env and the on-chain sponsor account). Exits ignore it. */
  paused(): Promise<boolean>;
  /** Mailed when the balance is low (at most once every four hours). */
  alertLowBalance(balance: bigint): Promise<void>;
  /** The relayer's balance below which we email. */
  lowBalance: bigint;
  /**
   * The Invite key (ADR 0012) and whether `authority` redeemed an Invite. Both are needed to co-sign a sponsored
   * `create_account` while the Invite gate is on; without them such an Account is refused.
   */
  invite?: { key: Keypair; redeemed(authority: string): Promise<boolean> };
  /** Mailed when the day's sponsored new Accounts reach `limits.onboardAlertAt` (at most once a day). */
  alertOnboarding?(used: number, max: number): Promise<void>;
  /** Assigns a joined Match to a table in the join's own transaction (ticket 07); without it the keeper assigns. */
  assigner?: Assigner;
  /** When each opener was last on their Match's page: no table goes to a Match whose opener is away. */
  presence: Pick<PresenceStore, "rows">;
  /**
   * Entries are closed for a release (a core upgrade that needs no Match left open): no open, join or boarding is built,
   * sponsored or self-paid, and `status` says so, so the page sends none from the Player's own SOL either.
   */
  closed?(): boolean;
  /** Buying Gemas is stopped: no purchase is built or sent. The page asks `/api/sponsor/purchases` before one the wallet pays for. */
  purchasesClosed?(): boolean;
  /** Whether `authority`'s 18+ confirmation is stored; throws when that cannot be read. */
  ageConfirmed(authority: string): Promise<boolean>;
  now(): number;
}

/** The decoded Match at `data`, or null when it is not a MatchState. */
function matchOf(data: Uint8Array): CoreMatch | null {
  try {
    return decodeMatch(data);
  } catch {
    return null;
  }
}
/** The opener's Account of an Open Match nobody has joined yet (null once it has a second Player or left Open, or when the data is not a MatchState). */
function openerAccountOf(data: Uint8Array): PublicKey | null {
  const m = matchOf(data);
  return !m || m.b || m.stage !== "open" ? null : m.a.player;
}
/** The opener and number of a Match, from its data (null when it is not a MatchState). */
function matchSeedOf(data: Uint8Array): HoldSeed | null {
  const m = matchOf(data);
  return m ? { kind: "match", account: m.opener.toBase58(), n: m.n.toString() } : null;
}

export interface WireIx {
  program: string;
  keys: { pubkey: string; signer: boolean; writable: boolean }[];
  /** base64 */
  data: string;
}

export function parseIntent(raw: unknown): Ix[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { ixs?: unknown }).ixs)) throw new DemoHttpError(400, "bad-request", "Malformed request.");
  try {
    return ((raw as { ixs: WireIx[] }).ixs).map((w) => ({
      programId: new PublicKey(w.program),
      keys: w.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: !!k.signer, isWritable: !!k.writable })),
      data: Buffer.from(w.data, "base64"),
    }));
  } catch {
    throw new DemoHttpError(400, "bad-request", "Malformed request.");
  }
}

export interface Built {
  /** Base64 of the unsigned v0 message the Player signs. */
  message: string;
  meta: string;
  mac: string;
  expiresAt: number;
  class: Plan["class"];
  /** A join was built without its table assignment (no table was free, or the packet was full): once the join confirms, ask for the table with `buildTable`. */
  table?: boolean;
}

interface Meta {
  completion: ReturnType<typeof completionEffects>;
  /** Where the created and ensured addresses come from, so a close can be proved without the keeper. */
  seeds?: Record<string, HoldSeed>;
  player: string;
  exp: number;
  /** The last block height that can hold it. Missing from a build made before the field existed: that one is never called expired. */
  lastValid?: number;
  reserve: string;
  fronted: string;
  cycle: boolean;
  fee: string;
  /** The user counter of a sponsored new Account, taken when it is sent. */
  onboard: string | null;
  /** The Invite key signs this transaction too. */
  invite: boolean;
  /** Full fee and rent cost authenticated with the built message. Older builds expire in75s. */
  cost?: string;
  admission?: boolean;
  /** What it takes from the day's limits when it is sent; an exit has none. */
  quota?: Quota;
  /** The transaction opens or joins a Match or a car: refused at the send too while entries are closed. */
  entries?: boolean;
  /** The transaction buys Gemas: refused at the send too while purchases are closed. */
  buys?: boolean;
  ataGrant?: string | null;
  /** The table lease taken for the `assign_match` that rides with the join; the operator signs the transaction too. */
  assign?: LeaseRef;
}

/** How long a self-paid join can be confirmed: its blockhash's 90 s and the page's 24 s of tries, with room to spare. */
export const SELF_CONFIRM_TTL_MS = 180_000;
interface SelfPaidMeta {
  match: string;
  game: GameId;
  /** Missing, like `player`, from a join built before the two existed. */
  exp?: number;
  player?: string;
  assign: LeaseRef;
}

/** What a self-paid build's MAC covers besides its meta: that meta only proves the build to `confirmSelfPaid`, never a transaction. */
const SELF_CONFIRM = Buffer.from("self-paid-confirm");
const mac = (key: Buffer, message: Uint8Array, meta: string) => createHmac("sha256", key).update(message).update("|").update(meta).digest("base64");
const macOk = (key: Buffer, message: Uint8Array, meta: string, given: string) => {
  const a = Buffer.from(mac(key, message, meta));
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
};

const refuse = (e: RuleError) => new DemoHttpError(e.code === "sponsor-paused" ? 503 : e.code.endsWith("limit") || e.code.startsWith("too-many") ? 429 : 400, e.code, e.message);

const coreCoder = new BorshInstructionCoder(coreIdl as Idl);

const namesKey = (v: unknown, ids: Set<string>): boolean => {
  if (v instanceof PublicKey) return ids.has(v.toBase58());
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    const bytes = Uint8Array.from(v as ArrayLike<number>);
    return bytes.length === 32 && ids.has(new PublicKey(bytes).toBase58());
  }
  if (v && typeof v === "object" && !BN.isBN(v)) return Object.values(v).some((x) => namesKey(x, ids));
  return false;
};

/**
 * A hand-built request must not play a Game this environment hides: no instruction may call or name its program,
 * name its Game record account, or carry its program id as an argument (open_match, create_request, open_ticket).
 */
export function refuseHiddenGames(ixs: Ix[], hidden: ReadonlySet<GameId> = HIDDEN_GAMES) {
  if (hidden.size === 0) return;
  const ids = new Set<string>();
  for (const g of hidden) {
    ids.add(GAME_IDS[g].toBase58());
    ids.add(gameRecordPda(GAME_IDS[g]).toBase58());
  }
  for (const ix of ixs) {
    const named = ids.has(ix.programId.toBase58()) || ix.keys.some((k) => ids.has(k.pubkey.toBase58()));
    const decoded = ix.programId.equals(CORE_ID) ? coreCoder.decode(Buffer.from(ix.data)) : null;
    if (named || (decoded && namesKey(decoded.data, ids))) throw refuse(new RuleError("game-hidden", "That Game is not available."));
  }
}

interface Held {
  undo: (() => Promise<void>) | null;
  assignment: Assignment | null;
}

/**
 * What the relayer sends for an accepted request, in order: the compute limit and price, the Player's instructions (rebuilt
 * from the accepted ones: the flags are those the allow-list checked), and the table assignment.
 * The sponsor compiles exactly this (`checkedV0`).
 */
export function sponsoredInstructions(o: {
  cu: number;
  ixs: { programId: PublicKey; keys: AccountMeta[]; data: Uint8Array }[];
  assignment: TransactionInstruction | null;
}): TransactionInstruction[] {
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units: o.cu }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }),
    ...o.ixs.map((i) => new TransactionInstruction({ programId: i.programId, keys: i.keys, data: Buffer.from(i.data) })),
    ...(o.assignment ? [o.assignment] : []),
  ];
}

const isPartyOf = (data: Uint8Array, player: PublicKey): boolean => {
  const m = matchOf(data);
  return !!m && [m.a, m.b].some((p) => p && p.player.equals(accountPda(player)));
};

/** Whether the Player is in the car: their seat mark names this car and their Account. */
async function isRiderOf(read: (k: PublicKey) => Promise<{ owner: PublicKey; data: Uint8Array } | null>, car: PublicKey, player: PublicKey): Promise<boolean> {
  const info = await read(seatMarkPda(car, accountPda(player)));
  if (!info || !info.owner.equals(CORE_ID)) return false;
  try {
    const mark = decodeSeatMark(info.data);
    return mark.matchKey.equals(car) && mark.account.equals(accountPda(player));
  } catch {
    return false;
  }
}

/** The token account grants are once per wallet and mint, ever: closing and reopening the account must not drain the relayer. */
const ATA_GRANT_WINDOW_MS = 100 * 365 * DAY;
const ataGrantKey = (player: PublicKey, mint: PublicKey) => `exit-ata:${player.toBase58()}:${mint.toBase58()}`;

/**
 * The accounts a Match's closing instruction may carry as remaining accounts, with whether each is writable (`closeRemaining` in
 * lib/chain/core/settle.ts, over every Tournament number the transaction can end up crediting): the Players' Accounts and their
 * Protections, and for a joined public Match the Tournaments (read-only) with both Players' TXP records and shards.
 */
function closingAccounts(m: CoreMatch, config: CoreConfig, opened: number): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const accounts = [m.a.player, ...(m.b ? [m.b.player] : [])];
  for (const a of accounts) {
    out.set(a.toBase58(), true);
    out.set(protectionsPda(a).toBase58(), true);
  }
  if (!m.private && m.b && m.tournament > 0n) {
    const numbers = new Set<bigint>([m.tournament]);
    for (let n = config.latestTournament; n <= config.latestTournament + BigInt(opened); n++) if (n > 0n) numbers.add(n);
    for (const n of numbers) {
      out.set(tournamentPda(n).toBase58(), false);
      for (const a of accounts) {
        out.set(txpRecordPda(n, a).toBase58(), true);
        out.set(shardPda(n, shardOf(a)).toBase58(), true);
      }
    }
  }
  return out;
}

export class Sponsor {
  constructor(private readonly d: SponsorDeps) {}

  get relayer(): PublicKey {
    return this.d.relayer.publicKey;
  }

  async status() {
    const balance = await this.d.chain.balance(this.relayer);
    return { relayer: this.relayer.toBase58(), paused: await this.d.paused(), closed: !!this.d.closed?.(), low: balance < this.d.lowBalance, tables: (await this.d.lookupTables()).map((t) => t.key.toBase58()) };
  }

  /**
   * One request's view of the chain: an account (or a Game's listing) is read once, at the same commitment, however many checks ask
   * for it. Never shared across requests; the balance is not part of it.
   */
  private reads(): Reads {
    const accounts = new Map<string, ReturnType<Reads["account"]>>();
    const listed = new Map<string, Promise<boolean>>();
    const once = <T,>(seen: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> => {
      let got = seen.get(key);
      if (!got) {
        got = read();
        seen.set(key, got);
        got.catch(() => seen.delete(key));
      }
      return got;
    };
    const account: Reads["account"] = (k) => once(accounts, k.toBase58(), () => this.d.chain.account(k));
    return {
      account,
      isListed: (p) => once(listed, p.toBase58(), () => this.listedNow(p, account)),
      prefetch: (keys) => {
        const fresh = [...new Map(keys.map((k) => [k.toBase58(), k])).values()].filter((k) => !accounts.has(k.toBase58()));
        if (!this.d.chain.accounts || fresh.length < 2) return;
        const batch = this.d.chain.accounts(fresh);
        // A failed batch falls back to reading each account on its own.
        fresh.forEach((k, i) => once(accounts, k.toBase58(), () => batch.then((got) => got[i], () => this.d.chain.account(k))));
      },
    };
  }

  private async balance(): Promise<Balance> {
    const [lamports, held] = await Promise.all([this.d.chain.balance(this.relayer), this.d.store.held()]);
    return { lamports, held };
  }

  /**
   * Whether `game` is listed, after bringing a record that is behind its program up to date. The refresh is confirmed before
   * anything is built: bundled with the Player's instruction it would be rolled back with it when that instruction fails.
   * After it, an extended program is listed as before and an upgraded one is not (the admin approves new code).
   */
  private async listedNow(game: PublicKey, account: Reads["account"]): Promise<boolean> {
    if (await this.d.isListed(game, account)) return true;
    if (!(await this.recordBuild(game, account))) return false;
    return this.d.isListed(game);
  }

  /** Records the build of a Game whose record is behind its program; true when it did. Throws when the record stays behind. */
  private async recordBuild(game: PublicKey, account: Reads["account"]): Promise<boolean> {
    const build = this.d.build;
    if (!build || !(await build.behind(game, account))) return false;
    try {
      await build.record(game);
    } catch (e) {
      console.error("[sponsor] refresh_listing failed", game.toBase58(), e);
      throw new DemoHttpError(503, "game-updating", GAME_UPDATING);
    }
    return true;
  }

  private refuseWhileClosed() {
    if (this.d.closed?.()) throw new DemoHttpError(503, "entries-closed", ENTRIES_CLOSED);
  }

  private refuseWhilePurchasesClosed() {
    if (this.d.purchasesClosed?.()) throw new DemoHttpError(503, PURCHASES_CLOSED_CODE, PURCHASES_CLOSED);
  }

  /**
   * A purchase or an entry is only for a Player who confirmed they are 18 or older. An unreadable record refuses too. Nothing
   * else asks: a Match already entered, its refund and its close, claims and cash-outs never wait for this.
   */
  private async requireAge(player: PublicKey) {
    let confirmed: boolean;
    try {
      confirmed = await this.d.ageConfirmed(player.toBase58());
    } catch (e) {
      console.error("[sponsor] 18+ confirmation not read", e);
      throw new DemoHttpError(503, AGE_UNREAD, AGE_UNREAD_TEXT);
    }
    if (!confirmed) throw new DemoHttpError(403, AGE_REQUIRED, AGE_REQUIRED_TEXT);
  }

  private async checkLow(lamports: bigint) {
    if (lamports >= this.d.lowBalance) return;
    if (await this.d.store.take("lowbal-alert", 1, 1, 4 * HOUR, this.d.now())) await this.d.alertLowBalance(lamports).catch((e) => console.error("[sponsor] low-balance email failed", e));
  }

  private async plan(r: Reads, ixs: Ix[], player: PublicKey): Promise<Plan> {
    refuseHiddenGames(ixs);
    const listed = new Set<string>();
    for (const p of new Set(ixs.map((i) => i.programId.toBase58()))) if (p !== CORE_ID.toBase58() && (await r.isListed(new PublicKey(p)))) listed.add(p);
    try {
      return planTransaction(ixs, { relayer: this.relayer, player, isGame: (p) => listed.has(p.toBase58()), inviteKey: this.d.invite?.key.publicKey });
    } catch (e) {
      if (e instanceof RuleError) throw refuse(e);
      throw e;
    }
  }

  /** An obligation (a Match) must exist before it is continued or exited; an admission creates its own, a join needs the one it enters. */
  private async requireObligations(r: Reads, plan: Plan) {
    const joins = plan.names.includes("join_match") || plan.names.includes("join_many_seat_match");
    const mustExist = plan.class === "admission" ? (joins ? plan.obligations.slice(0, 1) : []) : plan.obligations;
    for (const key of mustExist) {
      const a = await r.account(key);
      if (!a || !a.owner.equals(CORE_ID)) throw new DemoHttpError(400, "no-obligation", "There is nothing open there to continue.");
    }
  }

  /**
   * A Game step the relayer sends for a Player (ticket 04): the Player must be one of the Match's two Players (or their
   * funder), the Match may be sent each step a few times only, and the day's rent-fronting steps are capped overall.
   */
  private receiptRentCache: bigint | null = null;
  /** What the relayer fronts for a settlement receipt: the chain's own rent for the receipt's size, read once. */
  private async receiptRent(): Promise<bigint> {
    if (this.receiptRentCache === null) this.receiptRentCache = this.d.chain.rent ? await this.d.chain.rent(SETTLEMENT_RECEIPT_BYTES) : RECEIPT_RENT;
    return this.receiptRentCache;
  }

  /** Only a tight float needs a finalized closure walk. A fruitless walk can be reused for ten seconds. */
  private async fitsAfterRelease(balance: Balance, fits: (b: Balance) => boolean): Promise<boolean> {
    if (fits(balance)) return true;
    if (!this.d.chain.accountsTogether) return false;
    try {
      const chain = { accountsTogether: this.d.chain.accountsTogether.bind(this.d.chain) };
      await releaseClosedHolds(this.d.store, chain, async () => fits(await this.balance()), undefined, () => this.d.now());
    } catch (e) {
      console.error("[sponsor] releasing closed holds failed", e);
    }
    // A shared walk can continue after this caller had enough. Recheck against the latest balance.
    return fits(await this.balance());
  }

  private admissionFitsAfterRelease(balance: Balance, fronted: bigint, reserve: bigint): Promise<boolean> {
    return this.fitsAfterRelease(balance, (b) => admissionFits(this.d.limits, b, fronted, reserve));
  }

  private async admitGameStep(r: Reads, plan: Plan, player: PublicKey, now: number): Promise<() => Promise<void>> {
    const match = plan.obligations[0];
    const a = await r.account(match);
    const party = !!a && a.owner.equals(CORE_ID) && (isManySeat(a) ? await isRiderOf((k) => r.account(k), match, player) : isPartyOf(a.data, player));
    if (!party) throw new DemoHttpError(403, "not-your-match", "Free transactions are for the Players of a Match.");
    const perMatch = `gstep:${match.toBase58()}:${plan.names[plan.names.length - 1]}`;
    if (!(await this.d.store.take(perMatch, 1, this.d.limits.gameStepsPerMatch, 10 * 60_000, now))) throw new DemoHttpError(429, "match-limit", "That step was already sent for this Match.");
    const rent = plan.spend.refundable > 0n;
    if (rent && !(await this.d.store.take("gstep:day", 1, this.d.limits.rentExitsPerDay, DAY, now))) {
      await this.d.store.refund(perMatch, 1, now);
      throw new DemoHttpError(503, "sponsor-empty", "Free transactions are used up for today. Pay the network fee from your own SOL to finish this.");
    }
    return async () => {
      await this.d.store.refund(perMatch, 1, now);
      if (rent) await this.d.store.refund("gstep:day", 1, now);
    };
  }

  /**
   * Runs the finished Game step against the chain before anything is signed: it must succeed, and the relayer must end up
   * poorer by no more than the fee and the receipt's rent (what the step is meant to cost).
   */
  private async checkGameStepSimulation(message: ReturnType<TransactionMessage["compileToV0Message"]>, allowed: bigint) {
    if (!this.d.chain.simulate) throw new DemoHttpError(503, "sponsor-empty", "Free transactions are unavailable. Pay the network fee from your own SOL to finish this.");
    // The RPC reports the balance after the simulation but not before it, so the cost is the gap to a balance read just ahead,
    // and any other transaction the relayer pays in between (it pays for every Player) shows up as cost. A real overspend is the
    // same every time; a concurrent spend inflates one reading. So the least cost of up to three readings decides, and a
    // concurrent refund can only lower a reading (what the instructions allow to leave is bounded by the allow-list).
    const limit = allowed + BigInt(SIGNATURE_LAMPORTS);
    let cheapest: bigint | null = null;
    for (let attempt = 0; attempt < GAME_STEP_COST_READINGS; attempt++) {
      const before = await this.d.chain.balance(this.relayer);
      const sim = await this.d.chain.simulate(new VersionedTransaction(message), this.relayer);
      if (sim.err) throw new DemoHttpError(409, "would-fail", "That step cannot go through yet.");
      if (sim.lamports === null) break;
      const cost = before - sim.lamports;
      cheapest = cheapest === null || cost < cheapest ? cost : cheapest;
      if (cheapest <= limit) return;
    }
    throw new DemoHttpError(409, "costs-too-much", "That step would cost more than the fee and the receipt.");
  }

  /** Exits and continues are for Accounts: a throwaway key cannot make the relayer pay fees. */
  private async requireAccount(r: Reads, authority: PublicKey) {
    const a = await r.account(accountPda(authority));
    if (!a || !a.owner.equals(CORE_ID)) throw new DemoHttpError(403, "no-account", "Free transactions are for Accounts.");
  }

  /** A transaction with several signers (an entry's wallet and seat key): every signer but the Player's own and a seat key an entry names is an Account, not a throwaway key. */
  private async requireOtherSigners(r: Reads, plan: Plan, player: PublicKey, auth: BuildAuth) {
    const seats = plan.seatSigners;
    // a seat request's key was checked by checkAuth: the Match names it for this Player
    const checked = auth.kind === "seat" ? auth.signer : null;
    for (const sg of plan.signers) {
      if (sg.equals(player) || checked?.equals(sg) || seats.some((k) => k.equals(sg))) continue;
      await this.requireAccount(r, sg);
    }
  }

  /**
   * The Match a core close (`close_match`, `refund_match`) is for must be one this Player plays: the relayer pays the fee and
   * the receipt's rent for the Players of a Match, not for anyone's.
   */
  private async requireParty(r: Reads, plan: Plan, player: PublicKey) {
    if (!plan.names.some((n) => n === "close_match" || n === "refund_match")) return;
    const a = await r.account(plan.obligations[0]);
    if (!a || !a.owner.equals(CORE_ID) || !isPartyOf(a.data, player)) throw new DemoHttpError(403, "not-your-match", "Free transactions are for the Players of a Match.");
  }

  /**
   * An entry spends Gemas the Account holds: an Account with fewer than the entry gets no free transaction (core would refuse the
   * entry and the relayer would have paid for nothing). Each entry is the Player's own, and a join must name the pair counter its Match
   * and Account give.
   */
  private async requireGemas(r: Reads, plan: Plan, player: PublicKey) {
    for (const e of plan.entries) {
      if (!(await r.isListed(e.game))) throw new DemoHttpError(400, "unknown-game", "That Game is not listed.");
      if (!e.account.equals(accountPda(player))) throw new DemoHttpError(400, "bad-signer", "The Player must enter with their own Account.");
      const a = await r.account(e.account);
      let gemas = 0n;
      try {
        gemas = a && a.owner.equals(CORE_ID) ? decodeAccount(a.data).gemas : 0n;
      } catch {
        gemas = 0n;
      }
      if (gemas < e.entry) throw new DemoHttpError(403, "no-gemas", "Free transactions are for Accounts that hold the Gemas of the entry.");
      if (e.name === "join_match") {
        const m = await r.account(e.matchState);
        const open = m && m.owner.equals(CORE_ID) ? matchOf(m.data) : null;
        if (!open || !e.pair || !pairPda(open.opener, e.account).equals(e.pair)) throw new DemoHttpError(400, "bad-account", "That pair counter is not for this Match and Account.");
        if (!e.openerProtections?.equals(protectionsPda(open.opener))) throw new DemoHttpError(400, "bad-account", "Those Protections are not the Match opener's.");
        if (open.invited && !open.invited.equals(e.account)) throw new DemoHttpError(403, "not-invited", "This Challenge was sent to another Player. Only they can accept it.");
        if (isAwayAt((await r.account(e.openerProtections))?.data, Math.floor(this.d.now() / 1000))) throw new DemoHttpError(409, "opener-away", "The Player who opened this Match is taking a break, so it can't be joined.");
        if (open.game.equals(TRADING_DUEL_PROGRAM_ID) && !enterable("trading-duel", open.asset)) throw new DemoHttpError(400, "bad-asset", "Trading Duel plays SOL only.");
      }
    }
  }

  /**
   * What the Config and the chain must say about a purchase, a cash-out, the Tournaments a transaction opens and the accounts a close
   * carries. Returns the token account grant a cash-out's USDC account takes (once per wallet, ever) and the rent it costs (null when
   * the plan names none), and whether that account exists already (`hasAccount`).
   */
  private async requireChainFacts(r: Reads, plan: Plan, player: PublicKey): Promise<{ ataGrant: string | null; rent: bigint | null; hasAccount: boolean }> {
    const needsConfig = plan.opens.length > 0 || !!plan.buy || !!plan.cashOut || !!plan.closes;
    if (!needsConfig) return { ataGrant: null, rent: null, hasAccount: false };
    const cfg = await r.account(configPda());
    let config: CoreConfig;
    try {
      if (!cfg || !cfg.owner.equals(CORE_ID)) throw new Error("no config");
      config = decodeConfig(cfg.data);
    } catch {
      throw new DemoHttpError(503, "not-configured", "Tesoro isn't set up on this network yet.");
    }
    const bad = (code: string, message: string) => new DemoHttpError(400, code, message);
    if (plan.opens.length > 0 && plan.opens[0] !== config.latestTournament + 1n) throw bad("bad-tournament", "That Tournament is not the next one.");
    const latest = config.latestTournament + BigInt(plan.opens.length);
    if (plan.buy) {
      const b = plan.buy;
      if (!b.wallet.equals(player)) throw bad("bad-signer", "The Player must buy with their own wallet.");
      if (latest === 0n || !b.tournament.equals(tournamentPda(latest)) || !b.pool.equals(poolPda(latest))) throw bad("bad-tournament", "The purchase must go to the latest Tournament.");
      if (!b.source.equals(ataOf(b.wallet, b.payWith === "usdc" ? config.usdcMint : config.usdoMint))) throw bad("bad-account", "The purchase must pay from the wallet's own token account.");
      if (!b.reserve.equals(config.reserve) || !b.feeAccount.equals(config.feeAccount) || !b.usdoMint.equals(config.usdoMint)) throw bad("bad-account", "The purchase names the wrong Reserve, fee account or USDO.");
    }
    let ataGrant: string | null = null;
    let rent: bigint | null = null;
    let hasAccount = false;
    if (plan.cashOut) {
      const c = plan.cashOut;
      if (!c.wallet.equals(player)) throw bad("bad-signer", "The Player must cash out their own Gemas.");
      if (!c.source.equals(ataOf(c.wallet, config.usdoMint)) || !c.destination.equals(ataOf(c.wallet, config.usdcMint))) throw bad("bad-account", "The cash-out must use the wallet's own token accounts.");
      if (!c.reserve.equals(config.reserve) || !c.feeAccount.equals(config.feeAccount) || !c.usdoMint.equals(config.usdoMint)) throw bad("bad-account", "The cash-out names the wrong Reserve, fee account or USDO.");
      if (c.ata) {
        if (!c.ata.mint.equals(config.usdcMint)) throw bad("bad-setup", "The token account must be the USDC one.");
        // Whether the Player already has the USDC token account.
        hasAccount = !!(await r.account(c.ata.address))?.owner.equals(TOKEN_PROGRAM_ID);
        if (!hasAccount && !this.d.chain.rent) throw new DemoHttpError(503, "not-configured", "Token account funding is not configured.");
        rent = hasAccount ? 0n : await this.d.chain.rent!(165);
        if (!hasAccount) ataGrant = ataGrantKey(player, c.ata.mint);
      }
    }
    if (plan.closes) {
      const m = await r.account(plan.closes.match);
      const match = m && m.owner.equals(CORE_ID) ? matchOf(m.data) : null;
      if (!match) throw bad("no-obligation", "There is nothing open there to close.");
      const allowed = closingAccounts(match, config, plan.opens.length);
      for (const k of plan.closes.extras) {
        const writable = allowed.get(k.pubkey.toBase58());
        if (writable === undefined || writable !== k.isWritable) throw bad("bad-account", "A remaining account does not belong to this Match's close.");
      }
    }
    return { ataGrant, rent, hasAccount };
  }

  /**
   * The relayer pays the rent of a new seat page, so a join of a many-seat car may name only the page the app would: the
   * lowest page with a free seat, or the next new page when every page is full. A join of another page would let one Player
   * make the relayer pay for empty pages (join, step off, join again on the next page).
   */
  private async requireJoinPage(r: Reads, ixs: Ix[]) {
    for (const ix of ixs) {
      if (coreName(ix) !== "join_many_seat_match") continue;
      const car = ix.keys[JOIN_CAR_AT].pubkey;
      const read: Reader = {
        many: async (keys) =>
          Promise.all(
            keys.map(async (k) => {
              const a = await r.account(k);
              return a ? { data: Buffer.from(a.data), owner: a.owner, lamports: 0, executable: false, rentEpoch: 0 } : null;
            }),
          ),
      };
      const loaded = await loadCar(read, car).catch(() => null);
      const page = ix.data[8];
      const expected = loaded ? joinPage(loaded.car, loaded.pages) : 0;
      if (page !== expected) throw new DemoHttpError(409, "bad-page", "The car's seats moved. Try boarding again.");
    }
  }

  /** Refuses what the way the request was vouched for does not allow (see `BuildAuth`). */
  private async checkAuth(r: Reads, auth: BuildAuth, plan: Plan, ixs: Ix[], player: PublicKey) {
    if (auth.kind === "token") {
      if (plan.kind !== "core" || plan.onboarding || plan.playerSigns || !plan.names.every((n) => ENTRY_NAMES.has(n))) {
        throw new DemoHttpError(403, "wallet-only", "This needs your wallet.");
      }
      // Railcar's departure check is an entry step only inside a boarding transaction.
      if (plan.names.includes("check_departure") && !plan.names.includes("join_many_seat_match")) throw new DemoHttpError(403, "wallet-only", "This needs your wallet.");
    } else if (auth.kind === "seat") {
      if (!plan.names.every((n) => SEAT_STEP_NAMES.has(n))) throw new DemoHttpError(403, "wallet-only", "This needs your wallet.");
      if (!ixs.some((i) => i.keys.some((k) => k.pubkey.equals(auth.match)))) throw new DemoHttpError(400, "bad-request", "The request names another Match than the transaction.");
      const match = await r.account(auth.match);
      // A many-seat car names each seat's key in the seat (read through the Player's seat mark); a head-to-head Match on its sides.
      // A cancel is the opener's, and only while the Match is Open; the seat key of the other side cannot send it.
      const named =
        match && isManySeat(match)
          ? await carNamesSeatKey((k) => r.account(k), auth.match, accountPda(player), auth.signer, plan.names.every((n) => SEAT_CLEANUP_NAMES.has(n)))
          : matchNamesSeatKey(match, accountPda(player), auth.signer, plan.names.includes("refund_match"));
      if (!named) throw new DemoHttpError(403, "not-your-seat-key", "That key is not this Player's key for the Match.");
    }
  }

  /**
   * Whether the opener was on the Match's page in the last 30 s. A table starts the check-in clock, and who misses it loses, so
   * a Match whose opener is away waits for them; without a table in `TABLE_WAIT_SECS` both entries go back.
   */
  private async openerHere(matchKey: string): Promise<boolean> {
    return freshKeys(await this.d.presence.rows([matchKey]), this.d.now()).length > 0;
  }

  /** A build that took a table for a join of `who` fails or leaves without it. */
  private async dropTable(a: Assignment, who: string): Promise<void> {
    await this.d.assigner?.release(a).catch(() => undefined);
    await returnTablePlace(this.d.store, who, this.d.now()).catch(() => undefined);
  }

  /** The `assign_match` for the Match a join of the wallet `who` enters, or null (no free table, an absent opener, an unreadable Match, a Game we do not assign, too many tables held today for joins never sent): the join then goes alone, flagged `table` so the page asks for the table once it confirms. */
  private async assignJoin(r: Reads, join: NonNullable<ReturnType<typeof joinOf>>, who: string, holdMs?: number): Promise<Assignment | "busy" | "own" | null> {
    let counted = false;
    let got: Assignment | null = null;
    try {
      const m = await r.account(join.match);
      const opener = m && m.owner.equals(CORE_ID) ? openerAccountOf(m.data) : null;
      const seed = m && matchSeedOf(m.data);
      // Trading Duel's assign_match refuses every asset but SOL, and the join with it: such a Match is left to the keeper's refund path.
      if (join.game === "trading-duel" && !assignableAsset((m && matchOf(m.data))?.asset ?? -1)) return null;
      if (opener?.equals(join.joiner)) return "own";
      if (!opener || !seed) return null;
      const matchKey = `${seed.account}-${seed.n}`;
      if (!(await this.openerHere(matchKey))) return null;
      counted = await takeTablePlace(this.d.store, this.d.limits, who, this.d.now());
      if (counted) got = await this.d.assigner!.assign(join.game, join.match, opener, join.joiner, holderFor(randomUUID(), matchKey), matchKey, who, holdMs);
      return got;
    } catch (e) {
      if (e instanceof PlayerBusy) return "busy";
      console.error("[sponsor] table assignment failed; the join travels alone", e);
      return null;
    } finally {
      if (counted && !got) await returnTablePlace(this.d.store, who, this.d.now()).catch(() => undefined);
    }
  }

  /** The accounts a build's checks read, known once the request is planned (`Reads.prefetch`). */
  private accountsToCheck(plan: Plan, player: PublicKey, auth: BuildAuth): PublicKey[] {
    const keys = [accountPda(player), ...plan.obligations];
    for (const e of plan.entries) {
      keys.push(e.account, ...listingKeys(e.game));
      if (e.name === "join_match") keys.push(e.matchState, ...(e.openerProtections ? [e.openerProtections] : []));
    }
    if (plan.opens.length > 0 || plan.buy || plan.cashOut || plan.closes) keys.push(configPda());
    if (plan.closes) keys.push(plan.closes.match);
    if (auth.kind === "seat") keys.push(auth.match);
    return keys;
  }

  /** `sub` is the Privy user id the request came with (null only off production), the key of the one-Account-per-user gate. */
  async build(player: PublicKey, raw: unknown, sub: string | null = null, auth: BuildAuth = { kind: "wallet" }): Promise<Built> {
    // A Game step spends the Match's tries and the day's cap when it is admitted; any failure after that gives them back.
    const held: Held = { undo: null, assignment: null };
    try {
      return await this.buildWith(player, raw, sub, held, auth);
    } catch (e) {
      await held.undo?.();
      if (held.assignment) await this.dropTable(held.assignment, player.toBase58());
      throw e;
    }
  }

  private async buildWith(player: PublicKey, raw: unknown, sub: string | null, held: Held, auth: BuildAuth): Promise<Built> {
    const now = this.d.now();
    const who = player.toBase58();
    const r = this.reads();
    let ixs = parseIntent(raw);
    const plan = await this.plan(r, ixs, player);
    r.prefetch(this.accountsToCheck(plan, player, auth));
    await this.checkAuth(r, auth, plan, ixs, player);
    if (plan.kind === "game" && plan.spend.refundable > 0n) plan.spend.refundable += (await this.receiptRent()) - RECEIPT_RENT;
    const facts = await this.requireChainFacts(r, plan, player);
    if (facts.rent !== null) plan.spend.sunk = facts.rent;
    // The page always asks for the USDC account in front of a cash-out. One that exists is not created again:
    // the relayer signs no rent for it, and no grant is taken.
    if (facts.hasAccount) ixs = ixs.slice(1);
    await this.requireJoinPage(r, ixs);
    await this.requireParty(r, plan, player);
    if (facts.ataGrant && (await this.d.store.used(facts.ataGrant, ATA_GRANT_WINDOW_MS, now)) >= 1) throw new DemoHttpError(409, "setup-already-funded", "This token account was already funded. Restore it using the SOL returned when it was closed.");
    // Every admission is the Player's own: their wallet signs it, and with it the seat key an entry names.
    if (plan.class === "admission" && !plan.signers.some((s) => s.equals(player))) throw new DemoHttpError(400, "bad-signer", "The Player must sign what is sponsored for them.");
    // A seat request's key, checked above to be this Player's for the Match, signs for the Player (core's `acts_for`).
    const signsForPlayer = (sg: PublicKey) => sg.equals(player) || (auth.kind === "seat" && sg.equals(auth.signer));
    if (plan.playerSigns && !plan.signers.some(signsForPlayer)) throw new DemoHttpError(400, "bad-signer", "The Player must sign what is sponsored for them.");
    // Admissions and exits have separate build counters: spam on one can never use up the other (exits always work).
    // A join also carries the table assignment: the Table operator signs it and the relayer pays for that signature.
    const joining = this.d.assigner && plan.class === "admission" ? joinOf(ixs) : null;
    if (joining) plan.cu += ASSIGN_CU;
    const bucket = plan.class === "admission" ? "build" : "buildx";
    // By wallet however the request was vouched for: a login-only one proved the wallet is its user's (`verifySignedRequest`).
    const buildLimit = plan.class === "admission" ? this.d.limits.admissionBuildsPerDay : this.d.limits.buildsPerDay;
    if (!(await this.d.store.take(`${bucket}:${who}`, 1, buildLimit, DAY, now))) throw new DemoHttpError(429, "account-limit", "Too many requests today.");

    const fee = SIGNATURE_LAMPORTS * BigInt(1 + plan.signers.length + (joining ? 1 : 0)) + (BigInt(plan.cu) * BigInt(PRIORITY_MICROLAMPORTS)) / 1_000_000n;
    const enters = opensOrJoins(plan);
    if (enters) this.refuseWhileClosed();
    if (plan.buy) this.refuseWhilePurchasesClosed();
    const [balance] = await Promise.all([this.balance(), enters || plan.buy ? this.requireAge(player) : null]);
    await this.checkLow(balance.lamports);
    let reserve = 0n;
    let fronted = 0n;
    let onboard: string | null = null;
    const quota = quotaOf(plan, fee);

    if (plan.onboarding) {
      // A new Player has no Account and no Gemas: the gate is one Account per user, a daily cap, and the Invite when it is on.
      if (plan.signers.length !== 1 || !plan.signers[0].equals(player)) throw new DemoHttpError(400, "bad-signer", "Only the Player signs a new Account.");
      if (await r.account(accountPda(player))) throw new DemoHttpError(409, "has-account", "This wallet already has an Account.");
      if (plan.invite && !(this.d.invite && (await this.d.invite.redeemed(who)))) throw new DemoHttpError(403, "invite-required", "Use your Invite first.");
      onboard = onboardUserOf(sub, who);
      try {
        await checkOnboarding(this.d.store, this.d.limits, onboard, now);
      } catch (e) {
        if (e instanceof RuleError) throw refuse(e);
        throw e;
      }
    }
    if (plan.class !== "exit" && (await this.d.paused())) {
      throw new DemoHttpError(503, "sponsor-paused", PAUSED);
    }
    if (plan.class === "admission") {
      // The Gemas that fund an entry must be in the Player's Account; a purchase and a new Account need none (a purchase needs the Account).
      await this.requireGemas(r, plan, player);
      if (plan.noGemas && !plan.onboarding) await this.requireAccount(r, player);
      await this.requireOtherSigners(r, plan, player, auth);
      await this.requireObligations(r, plan);
      reserve = plan.names.some((n) => n === "open_match" || n === "join_match") ? this.d.limits.completionReserve : 0n;
      if (!(await this.admissionFitsAfterRelease(balance, plan.spend.refundable + plan.spend.sunk + fee, reserve))) {
        throw new DemoHttpError(503, "sponsor-paused", "Free transactions are used up for now. You can still play: pay the network fee from your own SOL.");
      }
      fronted = plan.spend.refundable + plan.spend.sunk + fee;
    } else {
      if (await exitsBlocked(this.d.store, this.d.limits, who, now)) throw new DemoHttpError(429, "too-many-failures", "Too many failed transactions today. Pay the network fee from your own SOL to finish this.");
      await this.requireAccount(r, player);
      await this.requireOtherSigners(r, plan, player, auth);
      await this.requireObligations(r, plan);
      const gameStep = plan.kind === "game" && plan.obligations.length > 0;
      if (gameStep) held.undo = await this.admitGameStep(r, plan, player, now);
      const cost = fee + plan.spend.sunk + plan.spend.refundable;
      // Only an exit may spend the SOL kept for exits: a profile save finishes nothing.
      if (plan.class === "continue") fronted = cost;
      const fits =
        plan.class === "continue"
          ? await this.admissionFitsAfterRelease(balance, cost, 0n)
          : gameStep && plan.spend.refundable > 0n
            ? await this.fitsAfterRelease(balance, (b) => rentExitFits(b, cost))
            : exitFits(balance, cost);
      if (!fits) throw new DemoHttpError(503, "sponsor-empty", "Free transactions are unavailable. Pay the network fee from your own SOL to finish this.");
    }
    if (quota) {
      try {
        await checkQuota(this.d.store, this.d.limits, quota, who, now);
      } catch (e) {
        if (e instanceof RuleError) throw refuse(e);
        throw e;
      }
    }

    // The blockhash is read alongside the table assignment, the last step before compiling, so it is no older than that step.
    const recent = this.d.chain.latestBlockhash();
    recent.catch(() => undefined);
    if (joining) {
      const got = await this.assignJoin(r, joining, who);
      if (typeof got === "object" && got) held.assignment = got;
    }
    const lookupTables = await this.d.lookupTables();
    const { blockhash, lastValidBlockHeight } = await recent;
    const refused: { last?: TxTooLarge } = {};
    const compile = (assignment: Assignment | null) => {
      const instructions = sponsoredInstructions({ cu: plan.cu, ixs, assignment: assignment?.ix ?? null });
      try {
        const message = checkedV0(this.relayer, blockhash, instructions, lookupTables);
        return { message, bytes: message.serialize() };
      } catch (e) {
        if (!(e instanceof TxTooLarge)) throw e;
        refused.last = e;
        return null;
      }
    };
    // A Backed entry (the Backing accounts) plus a seat key and the table assignment does not fit one packet: the join then
    // goes alone and the page asks for the table once it confirms (`buildTable`).
    let compiled = compile(held.assignment);
    if (!compiled && held.assignment) {
      await this.dropTable(held.assignment, who);
      held.assignment = null;
      compiled = compile(null);
    }
    if (!compiled) throw new DemoHttpError(400, "too-large", `This transaction is too large (${refused.last?.message ?? "over 1232 B"}). Prepare fewer items at a time.`);
    const { message, bytes } = compiled;
    if (held.undo) await this.checkGameStepSimulation(message, fee + plan.spend.refundable + plan.spend.sunk);
    const seeds = await holdSeeds(ixs, async (match) => {
      const a = await r.account(new PublicKey(match));
      return a && a.owner.equals(CORE_ID) ? matchSeedOf(a.data) : null;
    });
    const meta: Meta = { completion: completionEffects(ixs), seeds, player: who, exp: now + BUILD_TTL_MS, lastValid: lastValidBlockHeight, reserve: reserve.toString(), fronted: fronted.toString(), cycle: plan.names.includes("refund_match"), fee: fee.toString(), onboard, invite: plan.invite, cost: (fee + plan.spend.sunk + plan.spend.refundable).toString(), admission: plan.class === "admission", quota: quota ?? undefined, entries: enters, buys: !!plan.buy, ataGrant: facts.ataGrant, assign: held.assignment ? { leaseKey: held.assignment.leaseKey, holder: held.assignment.holder, lockKey: held.assignment.lockKey, claim: held.assignment.claim } : undefined };
    const metaText = JSON.stringify(meta);
    return { message: Buffer.from(bytes).toString("base64"), meta: metaText, mac: mac(this.d.macKey, bytes, metaText), expiresAt: meta.exp, class: plan.class, ...(joining && !held.assignment ? { table: true } : {}) };
  }

  /** Confirmed core joins include self-paid joins that never contacted the sponsor. */
  async backstopJoins(txs: RawTx[], sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))) {
    const joins = new Map<string, string>();
    for (const tx of txs) {
      for (const ix of coreInstructionsOf(tx)) {
        if (ix.name !== "join_match") continue;
        const match = ix.account("match_state");
        const player = ix.account("player_authority");
        if (match && player) joins.set(match, player);
      }
    }
    await Promise.all([...joins].map(async ([address, authority]) => {
      const match = new PublicKey(address);
      const player = new PublicKey(authority);
      const stop = this.d.now() + TABLE_WAIT_SECS * 1000;
      while (this.d.now() < stop) {
        try {
          const built = await this.tableForJoin(player, match, null);
          const tx = new VersionedTransaction(VersionedMessage.deserialize(Buffer.from(built.message, "base64")));
          const { signature } = await this.submit(Buffer.from(tx.serialize()).toString("base64"), built.meta, built.mac);
          console.info("[sponsor] assigned waiting Match", address, signature);
          return;
        } catch (e) {
          if (e instanceof DemoHttpError) {
            if (e.code === "assigned" || e.code === "table-window-ended") return;
            if (e.code === "bad-request" || e.code === "not-configured") {
              console.error("[sponsor] cannot assign Match", address, e.code);
              return;
            }
          }
          if (!(e instanceof DemoHttpError && ["no-table", "join-pending", "opener-absent"].includes(e.code))) {
            console.warn("[sponsor] retrying table", address, e);
          }
        }
        await sleep(Math.min(5000, Math.max(0, stop - this.d.now())));
      }
      console.warn("[sponsor] table wait expired", address);
    }));
  }

  /**
   * The table for a Match whose join went out without one (`Built.table`): the operator's `assign_match` alone, in a transaction
   * the relayer pays. Asked for by a Player of the joined Match, with the wallet or the seat key the Match names; same lease and
   * pool claim as an assignment inside the join (`submit` confirms it). Never for a Match that already has its Assignment.
   */
  async buildTable(player: PublicKey, matchAddress: PublicKey, auth: BuildAuth = { kind: "wallet" }): Promise<Built> {
    return this.tableForJoin(player, matchAddress, auth);
  }

  /** Only a confirmed join from the webhook uses null. Retries consume no Player builds or Player lease. */
  private async tableForJoin(player: PublicKey, matchAddress: PublicKey, auth: BuildAuth | null): Promise<Built> {
    if (auth?.kind === "token") throw new DemoHttpError(403, "wallet-only", "This needs your wallet.");
    const assigner = this.d.assigner;
    if (!assigner) throw new DemoHttpError(503, "not-configured", "Table assignment is not configured on this server.");
    const now = this.d.now();
    const r = this.reads();
    const account = accountPda(player);
    const match = await r.account(matchAddress);
    const state = match && match.owner.equals(CORE_ID) ? matchOf(match.data) : null;
    const mine = state && [state.a, state.b].find((x) => x?.player.equals(account));
    if (!state?.b || !mine) throw new DemoHttpError(403, "not-your-match", "Free transactions are for the Players of a joined Match.");
    if (auth?.kind === "seat" && (!auth.match.equals(matchAddress) || !mine.signer.equals(auth.signer))) throw new DemoHttpError(403, "not-your-seat-key", "That key is not this Player's key for the Match.");
    const game = gameOfProgram(state.game);
    if (!game || !canAssign(game) || (game === "trading-duel" && !assignableAsset(state.asset))) throw new DemoHttpError(400, "bad-request", "That Match has no table to assign.");
    const matchKey = `${state.opener}-${state.n}`;
    const [assignmentAddress] = PublicKey.findProgramAddressSync([Buffer.from("assign"), matchAddress.toBuffer()], GAME_IDS[game]);
    if (await r.account(assignmentAddress)) {
      // The webhook asks for every join that landed: whoever sent this one may be gone, so its table is recorded here.
      const table = auth === null && state.stage === "active" ? await readAssignedTable(r.account, game, matchAddress) : null;
      if (table) await assigner.record(game, table, matchKey);
      throw new DemoHttpError(409, "assigned", "That Match already has its table.");
    }
    const who = player.toBase58();
    const due = tableRefundBy(state.deadline, now / 1000);
    if (state.stage !== "active" || due === null || now >= due * 1000) throw new DemoHttpError(409, "table-window-ended", "This Match is no longer waiting for a table.");
    // An opener who asks is here.
    if (!account.equals(state.a.player) && !(await this.openerHere(matchKey))) throw new DemoHttpError(409, "opener-absent", "Your opponent is not on the page yet. The Match starts when they are back, or both entries return in a few minutes.");
    if (auth && !(await this.d.store.take(`table:${who}`, 1, this.d.limits.buildsPerDay, DAY, now))) throw new DemoHttpError(429, "account-limit", "Too many requests today.");
    let assignment: Assignment | null;
    try {
      assignment = await assigner.assignJoined(game, matchAddress, state.a.player, state.b.player, holderFor(randomUUID(), matchKey), matchKey, auth ? who : undefined);
    } catch (e) {
      if (e instanceof PlayerBusy) throw new DemoHttpError(429, "join-pending", "You already have a table request waiting. Try again in a minute.");
      throw e;
    }
    if (!assignment) throw new DemoHttpError(409, "no-table", "No table is free to assign right now.");
    try {
      const fee = SIGNATURE_LAMPORTS * 2n + (BigInt(ASSIGN_CU) * BigInt(PRIORITY_MICROLAMPORTS)) / 1_000_000n;
      const balance = await this.balance();
      await this.checkLow(balance.lamports);
      if (!exitFits(balance, fee)) throw new DemoHttpError(503, "sponsor-empty", "Free transactions are unavailable. Pay the network fee from your own SOL to finish this.");
      const { blockhash, lastValidBlockHeight } = await this.d.chain.latestBlockhash();
      const message = new TransactionMessage({
        payerKey: this.relayer,
        recentBlockhash: blockhash,
        instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: ASSIGN_CU }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }), assignment.ix],
      }).compileToV0Message();
      const bytes = message.serialize();
      const meta: Meta = { completion: { creates: [], ensures: [], closes: [] }, player: who, exp: now + BUILD_TTL_MS, lastValid: lastValidBlockHeight, reserve: "0", fronted: "0", cycle: false, fee: fee.toString(), onboard: null, invite: false, cost: fee.toString(), admission: false, assign: { leaseKey: assignment.leaseKey, holder: assignment.holder, lockKey: assignment.lockKey, matchLock: assignment.matchLock, claim: assignment.claim } };
      const metaText = JSON.stringify(meta);
      return { message: Buffer.from(bytes).toString("base64"), meta: metaText, mac: mac(this.d.macKey, bytes, metaText), expiresAt: meta.exp, class: "exit" };
    } catch (e) {
      await assigner.release(assignment).catch(() => undefined);
      throw e;
    }
  }

  /**
   * A join the Player pays for. The server adds the table assignment and signs it as the Table operator; the Player signs the
   * message and sends it. Only a lone `join_match` is accepted, with the Player as the only other signer and as fee payer, and
   * no instruction may name the operator: the operator's signature then can authorize nothing but the `assign_match` we add.
   */
  async buildSelfPaid(player: PublicKey, raw: unknown, auth: BuildAuth = { kind: "wallet" }): Promise<{ tx: string; expiresAt: number; meta: string; mac: string; lastValid: number }> {
    if (auth.kind === "seat") throw new DemoHttpError(403, "wallet-only", "This needs your wallet.");
    this.refuseWhileClosed();
    const assigner = this.d.assigner;
    if (!assigner) throw new DemoHttpError(503, "not-configured", "Table assignment is not configured on this server.");
    const now = this.d.now();
    const r = this.reads();
    const ixs = parseIntent(raw);
    refuseHiddenGames(ixs);
    const join = joinOf(ixs);
    const names = ixs.map((i) => (i.programId.equals(CORE_ID) ? (coreCoder.decode(Buffer.from(i.data))?.name ?? "?") : "?"));
    const joinIx = ixs[names.indexOf("join_match")];
    const lone = !!join && ixs.length === 1 && names[0] === "join_match";
    const named = lone && joinIx.keys.some((k) => k.pubkey.equals(assigner.operator));
    const seat = lone ? joinIx.keys[JOIN_SEAT_AT]?.pubkey.toBase58() : undefined;
    const signers = lone ? joinIx.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58()) : [];
    const payerOk = lone && joinIx.keys[0].pubkey.equals(player) && joinIx.keys[1].pubkey.equals(player) && join.joiner.equals(accountPda(player));
    if (!lone || named || !payerOk || signers.some((k) => k !== player.toBase58() && k !== seat)) throw new DemoHttpError(400, "bad-request", "That is not a join we can assign a table to.");
    // The count of builds and the lock on tables are the sponsored join's own: one of each per wallet, whichever way it asks.
    const who = player.toBase58();
    if (!(await this.d.store.take(`build:${who}`, 1, this.d.limits.admissionBuildsPerDay, DAY, now))) throw new DemoHttpError(429, "account-limit", "Too many requests today.");
    await this.requireAccount(r, player);
    await this.requireAge(player);
    // The Player pays for this join: it is not built while core would refuse it for a record that is behind the program.
    const refreshed = await this.recordBuild(GAME_IDS[join.game], r.account);
    let plan: Plan;
    try {
      plan = planCore(ixs, this.relayer);
    } catch (e) {
      if (e instanceof RuleError) throw refuse(e);
      throw e;
    }
    // The checks of a sponsored join: a table is held only for a Player who can enter. After a refresh the Game's record is read anew.
    await this.requireGemas(refreshed ? this.reads() : r, plan, player);
    const assignment = await this.assignJoin(r, join, who, START_WINDOW_MS);
    if (assignment === "busy") throw new DemoHttpError(429, "join-pending", "You already have a join waiting for a table. Send it, or try again in a minute.");
    if (assignment === "own") throw new DemoHttpError(409, "cannot-join", "You cannot join your own Match.");
    if (!assignment) throw new DemoHttpError(409, "no-table", "No table is free to assign right now.");
    try {
      const instructions = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 + ASSIGN_CU }),
        ...ixs.map((i) => new TransactionInstruction({ programId: i.programId, keys: i.keys, data: Buffer.from(i.data) })),
        assignment.ix,
      ];
      const { blockhash, lastValidBlockHeight } = await this.d.chain.latestBlockhash();
      let message;
      try {
        message = checkedV0(player, blockhash, instructions, await this.d.lookupTables());
      } catch (e) {
        if (e instanceof TxTooLarge) throw new DemoHttpError(400, "too-large", `This transaction is too large (${e.message}).`);
        throw e;
      }
      const tx = new VersionedTransaction(message);
      tx.sign([assigner.keypair]);
      // The Player's page sends this join itself, so its table is held for the whole start window from here. The pool claim waits
      // for `confirmSelfPaid` or the webhook, which ask base whether the Assignment exists.
      const confirms: SelfPaidMeta = { player: who, match: join.match.toBase58(), game: join.game, exp: now + SELF_CONFIRM_TTL_MS, assign: { leaseKey: assignment.leaseKey, holder: assignment.holder, lockKey: assignment.lockKey, claim: assignment.claim } };
      const meta = JSON.stringify(confirms);
      return { tx: Buffer.from(tx.serialize()).toString("base64"), expiresAt: now + BUILD_TTL_MS, meta, mac: mac(this.d.macKey, SELF_CONFIRM, meta), lastValid: lastValidBlockHeight };
    } catch (e) {
      await this.dropTable(assignment, who);
      throw e;
    }
  }

  /**
   * The Player sent the join `buildSelfPaid` made: when its Assignment exists on base (only the operator's `assign_match`, in a
   * landed transaction, creates it) the table is claimed in the pool.
   * False while the Assignment is not there yet, when it names another table than this build's, or when the meta is not ours or
   * past its expiry.
   */
  async confirmSelfPaid(metaText: string, given: string): Promise<boolean> {
    const assigner = this.d.assigner;
    if (!assigner || !macOk(this.d.macKey, SELF_CONFIRM, metaText, given)) return false;
    const meta = JSON.parse(metaText) as SelfPaidMeta;
    const claim = meta.assign.claim;
    // One with no expiry is taken: what protects the pool is the Assignment below, which must name this very table and epoch.
    if (!claim || (meta.exp !== undefined && this.d.now() > meta.exp)) return false;
    const table = await readAssignedTable(this.d.chain.account, meta.game, new PublicKey(meta.match));
    if (!table || !sameTable(table, { generation: claim.generation, index: claim.index, epoch: BigInt(claim.epoch) })) return false;
    await assigner.confirm(meta.assign);
    if (meta.player) await settleTablePlace(this.d.store, meta.player, meta.assign.holder, this.d.now());
    return true;
  }

  /** A transaction the page hands back: refused unless the relayer pays for it and our MAC covers its message and `metaText`. */
  private ours(txBase64: string, metaText: string, given: string): { tx: VersionedTransaction; bytes: Uint8Array; meta: Meta } {
    let tx: VersionedTransaction;
    try {
      tx = VersionedTransaction.deserialize(Buffer.from(txBase64, "base64"));
    } catch {
      throw new DemoHttpError(400, "bad-request", "Malformed transaction.");
    }
    const bytes = tx.message.serialize();
    if (!macOk(this.d.macKey, bytes, metaText, given)) throw new DemoHttpError(400, "not-ours", "That is not a transaction we built.");
    if (!tx.message.staticAccountKeys[0].equals(this.relayer)) throw new DemoHttpError(400, "not-ours", "That is not a transaction we built.");
    return { tx, bytes, meta: JSON.parse(metaText) as Meta };
  }

  /**
   * What became of a transaction `submit` was given, for a page that got no clear answer. `expired`: it is not on chain and
   * never will be (`lookUpTx`), so a page may send another in its place. The signature is told only once the chain has it: it is the relayer's,
   * and is kept back until then. A join that landed after `submit` gave up on it gets its table
   * recorded here, while its Match can still be waiting to start.
   */
  async outcome(txBase64: string, metaText: string, given: string): Promise<SentOutcome> {
    const { tx, meta } = this.ours(txBase64, metaText, given);
    tx.sign([this.d.relayer]);
    const signature = bs58.encode(tx.signatures[0]);
    const { outcome, err } = await lookUpTx(this.d.chain, signature, meta.lastValid);
    if (outcome === "landed") {
      if (meta.assign && this.d.now() <= meta.exp + SELF_CONFIRM_TTL_MS) await this.recordTable(meta.assign);
      return { outcome, signature };
    }
    return outcome === "failed" ? { outcome, signature, error: JSON.stringify(err) } : { outcome };
  }

  /**
   * Signs as fee payer and sends the message we built, once the Player's signature is on it. Every refusal comes before the send;
   * a send that did not work is a `SendFailed`, which says whether the transaction may be on its way. An error that is no
   * `DemoHttpError` came after the send.
   */
  async submit(txBase64: string, metaText: string, given: string, schedule: Schedule = inline): Promise<{ signature: string }> {
    const now = this.d.now();
    const { tx, bytes, meta } = this.ours(txBase64, metaText, given);
    if (!meta.completion) throw new DemoHttpError(409, "rebuild", "Build this transaction again.");
    if (now > meta.exp) throw new DemoHttpError(400, "expired", "That transaction expired. Try again.");
    // An entry built before the switch is not sent after it; an exit, a refund or a claim built before it still is.
    if (meta.entries) this.refuseWhileClosed();

    const keys = tx.message.staticAccountKeys;
    const required = tx.message.header.numRequiredSignatures;
    const operatorKey = meta.assign ? this.d.assigner?.keypair : undefined;
    if (meta.assign && !operatorKey) throw new DemoHttpError(400, "not-ours", "That is not a transaction we built.");
    const inviteKey = meta.invite ? this.d.invite?.key : undefined;
    if (meta.invite && !inviteKey) throw new DemoHttpError(400, "not-ours", "That is not a transaction we built.");
    for (let i = 1; i < required; i++) {
      if (inviteKey && keys[i].equals(inviteKey.publicKey)) continue;
      if (operatorKey && keys[i].equals(operatorKey.publicKey)) continue;
      const sig = tx.signatures[i];
      if (!sig || !nacl.sign.detached.verify(bytes, sig, keys[i].toBytes())) throw new DemoHttpError(400, "unsigned", "The transaction is not signed by the Player.");
    }
    tx.sign([this.d.relayer, ...(inviteKey ? [inviteKey] : []), ...(operatorKey ? [operatorKey] : [])]);
    // A request that arrives twice may find its purchase already sent: refusing it would tell the page that nothing was bought. Asked
    // only while closed: a store that fails here leaves it unknown whether the purchase went out.
    if (meta.buys && this.d.purchasesClosed?.() && !(await sentAlready(this.d.store, bs58.encode(tx.signatures[0]), now))) this.refuseWhilePurchasesClosed();
    // Built before the pause: like an entry or a purchase, it is not sent during it. Only an exit has no `quota`. A pause that cannot
    // be read counts as one: a clean refusal lets the page go on at once.
    const stopped = !!meta.quota && (await this.d.paused().catch(() => true)) && !(await sentAlready(this.d.store, bs58.encode(tx.signatures[0]), now));
    let sending = false;
    try {
      if (stopped) throw new DemoHttpError(503, "sponsor-paused", PAUSED);
      if (meta.assign && !(await this.d.assigner!.hold(meta.assign))) throw new DemoHttpError(409, "rebuild", "Build this transaction again.");
      return await this.broadcast(tx, meta, now, schedule, () => (sending = true));
    } catch (e) {
      // Its count (`quota`) is what tells copies apart.
      if (meta.assign && meta.quota) await this.freeUnsentJoin(meta.assign, meta.player, bs58.encode(tx.signatures[0]), now).catch((x) => console.error("[sponsor] table not freed", x));
      if (!sending && !(e instanceof DemoHttpError)) {
        console.error("[sponsor] failed before the send", e);
        throw new DemoHttpError(500, "error", "Free transactions are unavailable.");
      }
      throw e;
    }
  }

  /** The table of a join on chain is taken. False when that could not be written: its hold keeps the next join off it meanwhile. */
  private async recordTable(a: LeaseRef): Promise<boolean> {
    try {
      await this.d.assigner?.confirm(a);
      return true;
    } catch (e) {
      console.error("[sponsor] table not recorded", e);
      return false;
    }
  }

  /** A join was refused at its send: its table is free for the Player's next try, unless a copy of the join is on its way or landed. */
  private async freeUnsentJoin(a: LeaseRef, player: string, signature: string, now: number): Promise<void> {
    if (await sentAlready(this.d.store, signature, now)) return;
    await this.d.assigner?.release(a);
    await settleTablePlace(this.d.store, player, a.holder, now);
  }

  /** The send itself: the limits are taken, the transaction goes out, and what a failure did not use is given back. */
  private async broadcast(tx: VersionedTransaction, meta: Meta, now: number, schedule: Schedule, onSend: () => void): Promise<{ signature: string }> {
    const balance = await this.balance();
    if (!exitFits(balance, BigInt(meta.cost ?? meta.fee))) throw new DemoHttpError(503, "sponsor-empty", "Free transactions are unavailable. Pay the network fee from your own SOL.");
    // The completion reserve is held only for transactions that are really sent, so an unsent build holds nothing.
    if (meta.quota?.kind === "continue" && !(await this.admissionFitsAfterRelease(balance, BigInt(meta.fronted), 0n))) {
      throw new DemoHttpError(503, "sponsor-empty", "Free transactions are unavailable. Pay the network fee from your own SOL.");
    }
    if (meta.admission) {
      if (!(await this.admissionFitsAfterRelease(balance, BigInt(meta.fronted), BigInt(meta.reserve)))) {
        throw new DemoHttpError(503, "sponsor-paused", "Free transactions are used up for now. You can still play: pay the network fee from your own SOL.");
      }
    }
    // The day's quota is taken when the transaction is really sent, and given back only when nothing was broadcast.
    let admitted: Admission | null = null;
    // One sponsored Account per user: the slot is taken when the transaction is really sent and given back if it fails.
    let giveBack: (() => Promise<void>) | null = null;
    try {
      if (meta.quota) admitted = await admit(this.d.store, this.d.limits, meta.quota, meta.player, bs58.encode(tx.signatures[0]), now);
      if (meta.onboard) giveBack = await takeOnboarding(this.d.store, this.d.limits, meta.onboard, now);
    } catch (e) {
      await admitted?.undo();
      if (e instanceof RuleError) throw refuse(e);
      throw e;
    }
    if (meta.ataGrant && !(await this.d.store.take(meta.ataGrant, 1, 1, ATA_GRANT_WINDOW_MS, now))) {
      await admitted?.undo();
      await giveBack?.();
      throw new DemoHttpError(409, "setup-already-funded", "This payout token account was already funded.");
    }

    const hasCompletion = Object.values(meta.completion).some((keys) => keys.length > 0);
    const input = hasCompletion ? completionInput(tx, meta.completion, BigInt(meta.reserve), meta.seeds ?? {}) : null;
    let fresh: boolean;
    try {
      fresh = input ? await this.d.store.prepareCompletion(input) : true;
      // A fresh ensure may acquire a hold too. The RPC only reports journal freshness.
      if (fresh && input && (input.creates.length || input.ensures.length)) holdAdded(this.d.store);
    } catch (e) {
      await admitted?.undo();
      await giveBack?.();
      if (meta.ataGrant) await this.d.store.refund(meta.ataGrant, 1, now);
      throw e;
    }
    let signature: string;
    try {
      // Setup transactions hand back a quota or a grant on failure, so they wait for the failure to be final.
      onSend();
      signature = await this.d.chain.send(tx.serialize(), { failFast: !meta.onboard && !meta.ataGrant });
    } catch (e) {
      if (meta.assign && !meta.quota && e instanceof ChainTransactionFailed && e.beforeBroadcast) await this.d.assigner?.release(meta.assign).catch(() => undefined);
      await recordFailure(this.d.store, meta.player, now);
      // Refused before the network took it, and no other copy of it is on its way.
      let unsent = false;
      if (e instanceof ChainTransactionFailed && e.beforeBroadcast && fresh) {
        if (input) await this.d.store.finishCompletion(input.signature, false, true);
        unsent = admitted ? await admitted.undo() : true;
        await giveBack?.();
      }
      if (e instanceof ChainTransactionFailed && !e.beforeBroadcast) {
        if (input) await recoverCompletions(this.d.store, this.d.chain);
        await giveBack?.();
      }
      // An unknown broadcast outcome retains the grant: it may still land. Definite atomic failures spent no rent.
      if (meta.ataGrant && e instanceof ChainTransactionFailed && (e.beforeBroadcast ? fresh : true)) await this.d.store.refund(meta.ataGrant, 1, now);
      throw new SendFailed(`Transaction failed: ${(e as Error).message}`.slice(0, 300), unsent);
    }
    // The pool holds the table until the Match settles; the hold taken before the send covers the start window.
    const recorded = !meta.assign || (await this.recordTable(meta.assign));
    if (meta.cycle && fresh) await recordCycle(this.d.store, meta.player, now);
    if (meta.onboard && this.d.alertOnboarding) {
      const used = await onboardingAlertDue(this.d.store, this.d.limits, now);
      if (used !== null) await this.d.alertOnboarding(used, this.d.limits.onboardPerDay).catch((e) => console.error("[sponsor] onboarding alert failed", e));
    }
    // Neither changes the answer. A sent transaction is rarely final yet, so its journal is mostly the keeper's to reconcile;
    // accounting failures here leave durable work for it, without refunding admission holds.
    await schedule(async () => {
      if (meta.assign && !recorded) await this.recordTable(meta.assign);
      // A table request (`tableForJoin`) took no place: its join is on chain.
      if (meta.assign && meta.admission) await settleTablePlace(this.d.store, meta.player, meta.assign.holder, now).catch((e) => console.error("[sponsor] table place not given back", e));
      if (input) await recoverCompletions(this.d.store, this.d.chain, 1).catch((e) => console.error("[sponsor] completion recovery pending", e));
      await this.checkLow(await this.d.chain.balance(this.relayer)).catch((e) => console.error("[sponsor] low-balance check failed", e));
    });
    return { signature };
  }
}
