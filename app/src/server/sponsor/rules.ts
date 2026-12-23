/**
 * The relayer's allow-list: which instructions it will pay for, with which accounts, signers and writable flags, and how
 * many lamports one can cost it. Pure: no network, no keys. The service (./service.ts) only builds a transaction that
 * `planTransaction` accepted, and `planTransaction` has no other way to say yes.
 *
 * The paid-entry core (ADR 0016) has few instructions a Player's transaction needs: a new Account, a Profile, buying Gemas, cashing
 * out, an entry (open or join a Match), the closes of a Match, and the Tournaments (`open_tournament`) a purchase or a
 * public settle needs first. A Game's own steps (`finalize`, `refund_untabled`, `close_assignment`) are admitted through
 * `GAME_STEPS`. Everything that needs the chain (the Gemas an entry spends, the next Tournament number, the accounts a close
 * may name) is a field of the `Plan` that the service checks.
 */
import { MAX_MANY_SEAT_BATCH } from "@/lib/chain/many-seat";
import { BorshInstructionCoder, type Idl } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { tournamentPda } from "@/lib/chain/core/pdas";
import { isLadderEntry } from "@/lib/chain/core/ladder";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, ataOf } from "@/lib/chain/core/token";
import { matchIndexOf, stepSlots } from "./game-steps";
import { RAILCAR_ID, planRailcar } from "./rules-railcar";
import { TRADING_DUEL_PROGRAM_ID } from "@/games/trading-duel/chain";
import { enterable } from "@/lib/chain/queue";

export const CORE_ID = new PublicKey((coreIdl as { address: string }).address);
const CORE_IDL = coreIdl as unknown as Idl;
const coder = new BorshInstructionCoder(CORE_IDL);

export interface KeyMeta {
  pubkey: PublicKey;
  isSigner: boolean;
  isWritable: boolean;
}
export interface Ix {
  programId: PublicKey;
  keys: KeyMeta[];
  data: Uint8Array;
}

export class RuleError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Admission starts something new, continue moves an admitted obligation along, exit finishes or undoes one. */
export type OpClass = "admission" | "continue" | "exit";

/** What an instruction can cost the relayer, in lamports. */
export interface Spend {
  /** Fronted or deposited and returned to the relayer when the obligation closes. */
  refundable: bigint;
  /** Gone for good (rent of accounts that are never closed). */
  sunk: bigint;
}

type Args = Record<string, unknown>;

interface Row {
  class: OpClass;
  /** Account names where the relayer key may stand (payer, caller). It appears nowhere else. */
  relayer: readonly string[];
  /** How many accounts beyond the IDL's own the instruction may carry (a close's remaining accounts). */
  extra?: number;
  /** Compute unit limit the server sets. */
  cu: number;
  spend?: (args: Args) => Spend;
  /** The Player who asks must be one of the instruction's signers (an exit is the Player's own, not anyone's). */
  playerSigns?: boolean;
}

/** Rent of a Match's account, which the payer gets back when the Match closes (an estimate that bounds). */
export const MATCH_RECORD_RENT = 6_000_000n;
/** Rent of a pair counter (`PairState`), closed by anyone for its payer. */
export const PAIR_RENT = 2_000_000n;
/**
 * What one entry costs the relayer for good: its share of the Match's fees, start to close. The rent all comes back (close,
 * receipt and pair closes). Measured on 24 played devnet Matches, 2026-11-05 to 11-09: 20,800 to 88,140 lamports of fees
 * per whole Match, two entries.
 */
export const MATCH_SUNK = 50_000n;
export const RECEIPT_RENT = 2_000_000n;
/** Size of a tesoro_core settlement receipt account (1,275,080 lamports of rent on devnet). */
export const SETTLEMENT_RECEIPT_BYTES = 123;
/**
 * The rent of a TXP record (99 bytes) and of a Tournament's TXP shard (74 bytes) with 128 bytes of overhead, at 6,960
 * lamports per byte: a public settle creates them for the winner with the relayer as payer, and they come back when the
 * Tournament closes.
 */
export const TXP_RECORD_RENT = (99n + 128n) * 6_960n;
export const TXP_SHARD_RENT = (74n + 128n) * 6_960n;
/** The most a public settle creates: both Players' records and shards (a bound; the loser's are never made). */
export const PUBLIC_SETTLE_RENT = 2n * (TXP_RECORD_RENT + TXP_SHARD_RENT);
/**
 * Rent of what `open_tournament` makes (the Tournament, its Pool token account, 165 bytes). Nobody gets it back soon, so it is
 * sunk against the Account's day (a bound).
 */
export const OPEN_TOURNAMENT_SUNK = 6_000_000n;
/** A sponsored `create_account`: the sponsor repays the relayer, so this only bounds what the relayer fronts. Rent of 61 bytes + 128. */
export const ACCOUNT_SUNK = (61n + 128n) * 6_960n;
/** Upper bound for a fresh Profile (Profile::SPACE). Core repays the payer against profiles_cap only on creation. */
const PROFILE_SUNK = (96n + 128n) * 6_960n;
/** Rent of a token account (the Player's USDC account when it is missing), 165 bytes. */
export const TOKEN_ACCOUNT_RENT = 2_039_280n;
/** Most `open_tournament` one transaction carries (`MAX_OPENS_PER_TX` in lib/chain/core/ix.ts). */
export const MAX_OPENS = 3;
/**
 * Rent the relayer fronts for a many-seat (Railcar) seat, back when the seat and its car close: a seat page (8 + 72 + 10 seats
 * of 80 bytes, created by the first seat of a page) and the Player's seat mark (8 + 1 + 32 + 32 + 1 + 32 bytes), each with 128
 * bytes of overhead at 6,960 lamports per byte.
 */
export const SEAT_PAGE_RENT = (8n + 72n + 800n + 128n) * 6_960n;
export const SEAT_MARK_RENT = (106n + 128n) * 6_960n;
/** A many-seat car's own account (`ManySeatMatch`, 8 + 1 + 2 + 4 + 1 + 32 + the record), rent that comes back when the car closes. Bounds. */
export const CAR_MATCH_RENT = (1_200n + 128n) * 6_960n;
const NONE: Spend = { refundable: 0n, sunk: 0n };

/** The instructions of a Match's close take the closing accounts as remaining accounts (`lib/chain/core/closing.ts`). */
export const MAX_CLOSING_EXTRA = 40;

/**
 * One row per sponsored Tesoro Core instruction. Every name is checked against the IDL by the tests, so a renamed
 * instruction cannot leave a stale row.
 */
export const ROWS: Readonly<Record<string, Row>> = {
  // A new Player's Account: the relayer fronts the rent as `payer` and the sponsor pays it back in the same instruction. The one
  // extra account is the Invite key's signature while the Invite gate is on (only the Invite key, see `inviteKey`).
  create_account: { class: "admission", relayer: ["payer"], cu: 300_000, extra: 1, playerSigns: true, spend: () => ({ refundable: 0n, sunk: ACCOUNT_SUNK }) },
  set_profile: { class: "continue", relayer: ["payer"], cu: 200_000, playerSigns: true, spend: () => ({ refundable: 0n, sunk: PROFILE_SUNK }) },
  // The entry: wallet and seat key both sign, the relayer pays the Match's rent (back at close_match) and the fees.
  open_match: { class: "admission", relayer: ["payer"], cu: 400_000, spend: () => ({ refundable: MATCH_RECORD_RENT, sunk: MATCH_SUNK }) },
  join_match: { class: "admission", relayer: ["payer"], cu: 400_000, spend: () => ({ refundable: MATCH_RECORD_RENT + PAIR_RENT, sunk: MATCH_SUNK }) },
  // The Player buys Gemas and signs; the only rent the relayer may front is that of the Tournaments opened first.
  buy_gemas: { class: "admission", relayer: [], cu: 100_000, playerSigns: true },
  open_tournament: { class: "admission", relayer: ["payer"], cu: 100_000, spend: () => ({ refundable: 0n, sunk: OPEN_TOURNAMENT_SUNK }) },
  // Cashing out is the Player's own and never blocked by a Protection: an exit, not limited and not paused.
  cash_out: { class: "exit", relayer: [], cu: 100_000, playerSigns: true },
  // The caller is the relayer; the Match's rent goes to the account that paid it (core checks).
  close_match: { class: "exit", relayer: ["caller", "payer"], cu: 300_000 },
  refund_match: { class: "exit", relayer: ["caller", "payer"], cu: 300_000, extra: MAX_CLOSING_EXTRA, spend: () => ({ refundable: RECEIPT_RENT, sunk: 0n }) },
  // Many-seat Matches (Railcar). A seat: the relayer fronts the seat page it may create and the seat mark; both come back when the
  // car closes. It travels inside Railcar's boarding shapes (rules-railcar.ts). The seat key or the wallet steps a seat off.
  join_many_seat_match: { class: "admission", relayer: ["payer"], cu: 400_000, spend: () => ({ refundable: SEAT_PAGE_RENT + SEAT_MARK_RENT, sunk: 0n }) },
  step_off_many_seat_match: { class: "exit", relayer: ["mark_payer"], cu: 300_000, playerSigns: true },
  // Anyone may refund a car, pay its pages back, and close what a finished car leaves: the relayer is the caller, and the payer
  // that gets rent back.
  refund_many_seat_match: { class: "exit", relayer: ["caller", "payer"], cu: 300_000, spend: () => ({ refundable: RECEIPT_RENT, sunk: 0n }) },
  refund_many_seat_page: { class: "exit", relayer: ["caller"], cu: 300_000, extra: 24 },
  close_seat_mark: { class: "exit", relayer: ["caller", "payer"], cu: 100_000 },
  close_seat_page: { class: "exit", relayer: ["caller", "payer"], cu: 100_000 },
  close_many_seat_match: { class: "exit", relayer: ["caller", "payer"], cu: 100_000 },
};

export { MAX_MANY_SEAT_BATCH };
const CLOSE_ORDER = ["close_seat_mark", "close_seat_page", "close_many_seat_match"];
/**
 * A batch of one many-seat step: page refunds only, or the closes of a car in the order they can run (marks, then pages, then
 * the car, at most once).
 */
function isManySeatBatch(names: readonly string[]): boolean {
  if (names.length === 0 || names.length > MAX_MANY_SEAT_BATCH) return false;
  if (names.every((n) => n === "refund_many_seat_page")) return true;
  const at = names.map((n) => CLOSE_ORDER.indexOf(n));
  return at.every((v, i) => v >= 0 && (i === 0 || v >= at[i - 1])) && names.filter((n) => n === "close_many_seat_match").length <= 1;
}

/** Transactions that carry one core instruction after the prefix (`create_account`, `open_tournament`s) a shape allows. */
const SOLO = new Set(["set_profile", "open_match", "join_match", "close_match", "refund_match", "cash_out", "step_off_many_seat_match", "refund_many_seat_match"]);

/**
 * The ordered core instruction lists one sponsored transaction may carry (compute budget instructions are added by the
 * server and are not listed; a table assignment follows a join): a lone row; `create_account` alone; and
 * `[create_account?, open_tournament × 0 to 3, buy_gemas]`.
 */
export function isAllowedShape(names: readonly string[]): boolean {
  if (isManySeatBatch(names)) return true;
  if (names.length === 1 && names[0] === "create_account") return true;
  const at = names[0] === "create_account" ? 1 : 0;
  let opens = 0;
  while (names[at + opens] === "open_tournament") opens++;
  const rest = names.slice(at + opens);
  if (rest.length !== 1) return false;
  if (rest[0] === "buy_gemas") return opens <= MAX_OPENS;
  return at === 0 && opens === 0 && SOLO.has(rest[0]);
}

/** A Game's instructions: the relayer is never an account of one, and only the Player signs. */
export const MAX_GAME_IXS = 4;
export const MAX_DATA_BYTES = 1_000;
/** Priority fee the server attaches, in micro-lamports per compute unit. */
export const PRIORITY_MICROLAMPORTS = 1_000;
export const SIGNATURE_LAMPORTS = 5_000n;

interface IdlAccount {
  name: string;
  writable?: boolean;
  signer?: boolean;
  optional?: boolean;
  address?: string;
  pda?: { seeds: { kind: string; value?: number[]; path?: string }[]; program?: { kind: string; value?: number[] } };
}
interface IdlIx {
  name: string;
  accounts: IdlAccount[];
  args: { name: string; type: unknown }[];
}
const idlIx = (name: string) => (CORE_IDL.instructions as unknown as IdlIx[]).find((i) => i.name === name);

/** The instruction `data` encodes, or null when it is none of tesoro_core's (or its arguments are cut short). */
function decode(data: Uint8Array) {
  try {
    return coder.decode(Buffer.from(data));
  } catch {
    return null;
  }
}

/** The tesoro_core instruction an instruction is, or null. */
export function coreName(ix: Ix): string | null {
  return ix.programId.equals(CORE_ID) ? (decode(ix.data)?.name ?? null) : null;
}

/** The arguments of a tesoro_core instruction. */
export function coreArgs(ix: Ix): Args {
  return (decode(ix.data)?.data ?? {}) as Args;
}

/** An entry the transaction makes: the Account that spends `entry` Gemas must hold them. */
export interface EntryPlan {
  name: "open_match" | "join_match" | "join_many_seat_match";
  game: PublicKey;
  /** Base units. */
  entry: bigint;
  /** The Player's Account. */
  account: PublicKey;
  matchState: PublicKey;
  pair: PublicKey | null;
  /** A join's last account: the Protections of the Match's opener, checked against the Match by the service. */
  openerProtections: PublicKey | null;
}

/** A purchase: the service checks the Tournament, the Pool and the token accounts against Config. */
export interface BuyPlan {
  wallet: PublicKey;
  tournament: PublicKey;
  pool: PublicKey;
  source: PublicKey;
  reserve: PublicKey;
  feeAccount: PublicKey;
  usdoMint: PublicKey;
  payWith: "usdc" | "usdo";
}

/** A cash-out and the Player's USDC token account the relayer creates in front of it, when it does. */
export interface CashOutPlan {
  wallet: PublicKey;
  source: PublicKey;
  destination: PublicKey;
  reserve: PublicKey;
  feeAccount: PublicKey;
  usdoMint: PublicKey;
  ata: { address: PublicKey; mint: PublicKey } | null;
}

/** The instruction that closes a Match and the remaining accounts it carries: the service proves each belongs to that Match. */
export interface ClosePlan {
  match: PublicKey;
  extras: KeyMeta[];
}

/**
 * The transaction opens a Match or a car, or takes a side or a seat in one: what the entries switch closes. A car opened
 * with nobody aboard (Railcar's `open_car` alone) carries no entry and still counts.
 */
export const opensOrJoins = (plan: Pick<Plan, "entries" | "names">): boolean => plan.entries.length > 0 || plan.names.includes("open_car");

export interface Plan {
  kind: "core" | "game";
  names: string[];
  class: OpClass;
  spend: Spend;
  cu: number;
  /** Accounts named like an obligation, for the exit check and the reserve. */
  obligations: PublicKey[];
  /** The pair counter of a join, for the per-pair limit. */
  pair: PublicKey | null;
  /** Signers other than the relayer. */
  signers: PublicKey[];
  /** The seat keys an entry names (`seat_signer`): throwaway device keys, not Accounts' wallets. */
  seatSigners: PublicKey[];
  /** An instruction in the plan is the Player's own: the Player who asks must be one of its signers. */
  playerSigns: boolean;
  /** The transaction creates the Player's Account: it has no Gemas (and no Account) yet. */
  onboarding: boolean;
  /** The Invite key signs it too (the server adds that signature). */
  invite: boolean;
  /** An admission that needs no Gemas: a purchase and a new Account. */
  noGemas: boolean;
  entries: EntryPlan[];
  /** The Tournament numbers the transaction opens, in order: the service proves the first is the next one. */
  opens: bigint[];
  buy?: BuyPlan;
  cashOut?: CashOutPlan;
  /** A close with remaining accounts (`refund_match`, a Game's `finalize` or `refund_untabled`). */
  closes?: ClosePlan;
}

const seedBytes = (type: unknown, v: unknown): Buffer | null => {
  const bn = (x: unknown, n: number) => {
    const b = Buffer.alloc(n);
    b.writeBigUInt64LE(BigInt(String(x)), 0);
    return b;
  };
  if (type === "u64") return bn(v, 8);
  if (type === "pubkey") return new PublicKey(v as PublicKey).toBuffer();
  if (type === "u32") {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(Number(v));
    return b;
  }
  if (type === "u8") return Buffer.from([Number(v)]);
  return null;
};

/**
 * The PDA an IDL account is declared to be, or null when a seed reads account data we do not have (a Match's opener and
 * number, `Config.latest_tournament`): the service checks those against the chain.
 */
function expectedPda(acc: IdlAccount, ix: IdlIx, byName: Map<string, PublicKey>, args: Args): PublicKey | null {
  if (!acc.pda) return null;
  const seeds: Buffer[] = [];
  for (const s of acc.pda.seeds) {
    if (s.kind === "const") seeds.push(Buffer.from(s.value ?? []));
    else if (s.kind === "account" && s.path && !s.path.includes(".")) {
      const k = byName.get(s.path);
      if (!k) return null;
      seeds.push(k.toBuffer());
    } else if (s.kind === "arg" && s.path) {
      const b = seedBytes(ix.args.find((a) => a.name === s.path)?.type, args[s.path]);
      if (!b) return null;
      seeds.push(b);
    } else return null;
  }
  return PublicKey.findProgramAddressSync(seeds, CORE_ID)[0];
}

const u64Of = (v: unknown): bigint => BigInt(String(v));

/** `skipShape`: the instructions are the prefix of a larger transaction another planner checks (a Game's finalize). */
export function planCore(ixs: Ix[], relayer: PublicKey, inviteKey?: PublicKey, skipShape = false): Plan {
  let invite = false;
  const names: string[] = [];
  let spend: Spend = { ...NONE };
  let cu = 0;
  let cls: OpClass = "exit";
  const order: OpClass[] = ["exit", "continue", "admission"];
  const obligations: PublicKey[] = [];
  let pair: PublicKey | null = null;
  const signers = new Map<string, PublicKey>();
  const seatSigners = new Map<string, PublicKey>();
  const entries: EntryPlan[] = [];
  const opens: bigint[] = [];
  let buy: BuyPlan | undefined;
  let cashOut: CashOutPlan | undefined;
  let closes: ClosePlan | undefined;
  let playerSigns = false;

  for (const ix of ixs) {
    const decoded = decode(ix.data);
    if (!decoded) throw new RuleError("unknown-instruction", "That instruction is not one we pay for.");
    const name = decoded.name;
    const row = ROWS[name];
    const def = idlIx(name);
    if (!row || !def) throw new RuleError("unknown-instruction", `${name} is not one we pay for.`);
    if (ix.data.length > MAX_DATA_BYTES) throw new RuleError("too-large", "Instruction data is too large.");
    const args = decoded.data as Args;
    if (name === "open_match" || name === "join_match" || name === "join_many_seat_match") {
      if (!isLadderEntry(u64Of(args.entry))) throw new RuleError("bad-entry", "That entry is not one of the sizes: 1, 5 or 10 Gemas.");
    }
    if (name === "open_match" && (args.game as PublicKey).equals(TRADING_DUEL_PROGRAM_ID) && !enterable("trading-duel", Number(args.asset))) throw new RuleError("bad-asset", "Trading Duel plays SOL only.");
    const own = def.accounts.length;
    if (ix.keys.length < own || ix.keys.length > own + (row.extra ?? 0)) throw new RuleError("bad-accounts", `${name} has the wrong number of accounts.`);

    const byName = new Map<string, PublicKey>();
    def.accounts.forEach((a, i) => byName.set(a.name, ix.keys[i].pubkey));
    // The relayer may pay Account or Profile rent only when the sponsor account is there to repay it.
    if ((name === "create_account" || name === "set_profile") && byName.get("payer")?.equals(relayer) && byName.get("sponsor")?.equals(CORE_ID)) {
      throw new RuleError("bad-accounts", `${name}: the relayer needs the sponsor account.`);
    }
    if (row.playerSigns) playerSigns = true;

    ix.keys.forEach((k, i) => {
      const acc = def.accounts[i];
      const isRelayer = k.pubkey.equals(relayer);
      if (!acc) {
        // The Invite key's co-signature on a new Account: the one signer that is not the Player or the relayer.
        if (name === "create_account") {
          if (!inviteKey || !k.pubkey.equals(inviteKey) || !k.isSigner || k.isWritable || i !== own) throw new RuleError("bad-accounts", "create_account: the only extra account is the Invite key's signature.");
          invite = true;
          return;
        }
        // A close's remaining accounts: read or write, never a signer, never the relayer.
        if (k.isSigner || isRelayer) throw new RuleError("bad-accounts", `${name}: extra accounts may not sign or be the relayer.`);
        return;
      }
      const placeholder = acc.optional && k.pubkey.equals(CORE_ID);
      const wantWritable = !!acc.writable && !placeholder;
      const wantSigner = !!acc.signer && !placeholder;
      if (k.isSigner !== wantSigner || k.isWritable !== wantWritable) {
        throw new RuleError("bad-flags", `${name}: ${acc.name} has the wrong signer or writable flag.`);
      }
      if (isRelayer && !row.relayer.includes(acc.name)) throw new RuleError("relayer-in-accounts", `${name}: the relayer may not be ${acc.name}.`);
      if (k.isSigner && !isRelayer) signers.set(k.pubkey.toBase58(), k.pubkey);
    });

    // Fixed accounts must be the real ones.
    def.accounts.forEach((acc, i) => {
      const key = ix.keys[i].pubkey;
      if (acc.optional && key.equals(CORE_ID)) return;
      if (acc.address && !key.equals(new PublicKey(acc.address))) throw new RuleError("bad-account", `${name}: ${acc.name} is not the expected program.`);
      const want = expectedPda(acc, def, byName, args);
      if (want && !want.equals(key)) throw new RuleError("bad-account", `${name}: ${acc.name} is not the expected address.`);
    });

    const matchState = byName.get("match_state");
    if (matchState) obligations.push(matchState);
    const seat = byName.get("seat_signer");
    if (seat) seatSigners.set(seat.toBase58(), seat);

    if (name === "join_many_seat_match") {
      entries.push({ name, game: byName.get("game_program")!, entry: u64Of(args.entry), account: byName.get("player_account")!, matchState: matchState!, pair: null, openerProtections: null });
    }
    if (name === "open_match" || name === "join_match") {
      entries.push({ name, game: args.game as PublicKey, entry: u64Of(args.entry), account: byName.get("player_account")!, matchState: matchState!, pair: name === "join_match" ? (byName.get("pair") ?? null) : null, openerProtections: name === "join_match" ? (byName.get("opener_protections") ?? null) : null });
      if (name === "join_match") pair = byName.get("pair") ?? null;
    }
    if (name === "open_tournament") {
      const n = u64Of(args.n);
      if (n < 1n) throw new RuleError("bad-args", "Tournaments are numbered from 1.");
      const prev = byName.get("previous")!;
      if (n > 1n ? !prev.equals(tournamentPda(n - 1n)) : !prev.equals(CORE_ID)) throw new RuleError("bad-account", "open_tournament: previous is not the Tournament before.");
      if (opens.length > 0 && n !== opens[opens.length - 1] + 1n) throw new RuleError("bad-args", "Tournaments open one after the other.");
      opens.push(n);
    }
    if (name === "buy_gemas") {
      const wallet = byName.get("wallet")!;
      const payWith = "Usdc" in (args.pay_with as object) ? "usdc" : "usdo";
      buy = { wallet, tournament: byName.get("tournament")!, pool: byName.get("pool")!, source: byName.get("source")!, reserve: byName.get("reserve")!, feeAccount: byName.get("fee_account")!, usdoMint: byName.get("usdo_mint")!, payWith };
    }
    if (name === "cash_out") {
      const g = (n: string) => byName.get(n)!;
      cashOut = { wallet: g("wallet"), source: g("source"), destination: g("destination"), reserve: g("reserve"), feeAccount: g("fee_account"), usdoMint: g("usdo_mint"), ata: null };
    }
    if (name === "refund_match") closes = { match: matchState!, extras: ix.keys.slice(own) };

    names.push(name);
    const s = row.spend?.(args) ?? NONE;
    spend = { refundable: spend.refundable + s.refundable, sunk: spend.sunk + s.sunk };
    cu += row.cu;
    if (order.indexOf(row.class) > order.indexOf(cls)) cls = row.class;
  }

  if (!skipShape && !isAllowedShape(names)) {
    throw new RuleError("bad-shape", `${names.join(" + ")} is not a transaction we pay for.`);
  }
  // A purchase or an entry after a new Account is the Player's own: it must be the Account being created.
  if (names.includes("create_account") && buy && !buy.wallet.equals(createdWallet(ixs))) throw new RuleError("bad-shape", "The purchase must be by the wallet whose Account is created.");
  const creating = names.includes("create_account");
  return {
    kind: "core",
    names,
    class: cls,
    spend,
    cu: Math.min(cu, 1_400_000),
    obligations: [...new Map(obligations.map((o) => [o.toBase58(), o])).values()],
    pair,
    signers: [...signers.values()],
    seatSigners: [...seatSigners.values()],
    playerSigns,
    onboarding: creating,
    invite,
    noGemas: creating || names.includes("buy_gemas") || names.includes("cash_out"),
    entries,
    opens,
    buy,
    cashOut,
    closes,
  };
}

const createdWallet = (ixs: Ix[]): PublicKey => ixs.find((i) => coreName(i) === "create_account")!.keys[0].pubkey;

/**
 * The idempotent creation of the Player's own USDC token account in front of `cash_out`: exactly the instruction
 * `createAtaIdempotentIx` builds, the relayer paying, the Player owning. The service proves the mint is Config's USDC and the
 * account is missing.
 */
function planCashOut(ixs: Ix[], relayer: PublicKey, inviteKey?: PublicKey): Plan {
  const [create, cash] = ixs;
  if (ixs.length !== 2 || !create.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || coreName(cash) !== "cash_out") throw new RuleError("bad-shape", "A token account may be created only right before a cash-out.");
  if (create.keys.length !== 6 || create.data.length !== 1 || create.data[0] !== 1) throw new RuleError("bad-shape", "Only one idempotent token account may be prepared.");
  const [payer, ata, owner, mint, system, token] = create.keys;
  const flags = [[true, true], [false, true], [false, false], [false, false], [false, false], [false, false]];
  if (create.keys.some((k, i) => k.isSigner !== flags[i][0] || k.isWritable !== flags[i][1])) throw new RuleError("bad-flags", "Token account flags are invalid.");
  const plan = planCore([cash], relayer, inviteKey);
  const wallet = plan.cashOut!.wallet;
  if (!payer.pubkey.equals(relayer) || !owner.pubkey.equals(wallet) || !system.pubkey.equals(SystemProgram.programId) || !token.pubkey.equals(TOKEN_PROGRAM_ID)) throw new RuleError("bad-account", "The token account's owner or programs are invalid.");
  if (!ata.pubkey.equals(ataOf(wallet, mint.pubkey)) || !ata.pubkey.equals(plan.cashOut!.destination)) throw new RuleError("bad-account", "The token account must be this wallet's USDC account.");
  return { ...plan, names: ["create_token_account", ...plan.names], cu: plan.cu + 50_000, spend: { refundable: 0n, sunk: TOKEN_ACCOUNT_RENT }, cashOut: { ...plan.cashOut!, ata: { address: ata.pubkey, mint: mint.pubkey } } };
}

/**
 * The base-layer Game instructions a Player's page may have the relayer send as `caller` (ticket 04). Every one is
 * permissionless (anyone may call it), so nobody signs but the relayer; every other Game step runs on the rollup, which
 * charges no fee. `assign_match` is the operator's, so it is not here. A new row is `name: { disc, rent }` plus its layout in
 * ./game-steps.ts (the IDL gives every account's flags; the sponsor derives every key) and its abuse tests. `rent` is what the
 * relayer fronts and gets back: the receipt, until the keeper closes it, and for a public finalize the winner's TXP record
 * and shard, until their Tournament closes. The service replaces the receipt's part with the live rent.
 * Discriminators are the same in every Game.
 */
export const GAME_STEPS = {
  finalize: { disc: Buffer.from([171, 61, 218, 56, 127, 115, 12, 217]), rent: RECEIPT_RENT + PUBLIC_SETTLE_RENT },
  refund_untabled: { disc: Buffer.from([86, 179, 79, 68, 70, 100, 97, 237]), rent: RECEIPT_RENT },
  /** The caller is read-only and pays nothing but the fee: the Assignment's rent goes back to its `payer` (the operator), never to the caller. */
  close_assignment: { disc: Buffer.from([180, 122, 187, 197, 166, 152, 1, 222]), rent: 0n },
} as const;
export type GameStep = keyof typeof GAME_STEPS;
export const GAME_STEP_NAMES = Object.keys(GAME_STEPS) as GameStep[];

function gameStepOf(ix: Ix): GameStep | null {
  const data = Buffer.from(ix.data);
  return GAME_STEP_NAMES.find((n) => data.equals(GAME_STEPS[n].disc)) ?? null;
}

/**
 * A listed Game's permissionless step with the relayer as `caller` (ticket 04): a Player with no SOL still settles or is
 * refunded. Every account of the Game's own layout must be the one its IDL names there, derived from the Game and the Match,
 * with exactly the IDL's signer and writable flags; only the table and the operator's `payer` are left to the program. The
 * relayer is the caller and appears nowhere else. Remaining accounts (the closing accounts the core finds by address) are
 * never signers and never the relayer; the service proves they belong to the Match. A `finalize` may be preceded by up to
 * `MAX_OPENS` `open_tournament`s (`prefix`, already planned).
 */
function planGameStep(ix: Ix, name: GameStep, relayer: PublicKey, prefix: Plan | null): Plan {
  const matchAt = matchIndexOf(ix.programId, name);
  const slots = matchAt < 0 ? null : stepSlots(ix.programId, name, matchAt, ix.keys.map((k) => k.pubkey), relayer);
  if (!slots) throw new RuleError("bad-shape", `That is not a Game ${name}.`);
  slots.forEach(({ slot, expect }, i) => {
    const k = ix.keys[i];
    if (i > 0 && k.pubkey.equals(relayer)) throw new RuleError("relayer-in-accounts", `${name}: the relayer may only be the caller.`);
    if (expect && !k.pubkey.equals(expect)) throw new RuleError("bad-accounts", `${name}: ${slot.name} is not the one for this Match.`);
    if (k.isSigner !== slot.signer || k.isWritable !== slot.writable) throw new RuleError("bad-flags", `${name}: ${slot.name} has the wrong signer or writable flag.`);
  });
  const extras = ix.keys.slice(slots.length);
  if (extras.length > MAX_CLOSING_EXTRA) throw new RuleError("bad-accounts", `${name}: too many remaining accounts.`);
  if (extras.some((k) => k.isSigner || k.pubkey.equals(relayer))) throw new RuleError("bad-accounts", `${name}: remaining accounts may not sign or be the relayer.`);
  if (prefix && name !== "finalize") throw new RuleError("bad-shape", "Only a finalize may open Tournaments first.");
  const match = ix.keys[matchAt].pubkey;
  return {
    kind: "game",
    names: [...(prefix?.names ?? []), name],
    class: "exit",
    spend: { refundable: GAME_STEPS[name].rent, sunk: prefix?.spend.sunk ?? 0n },
    cu: 400_000 + (prefix?.cu ?? 0),
    obligations: [match],
    pair: null,
    signers: [],
    seatSigners: [],
    playerSigns: false,
    onboarding: false,
    invite: false,
    noGemas: false,
    entries: [],
    opens: prefix?.opens ?? [],
    closes: { match, extras },
  };
}

function planGame(ixs: Ix[], relayer: PublicKey, player: PublicKey): Plan {
  const program = ixs[0].programId;
  const first = ixs[0];
  const step = ixs.length === 1 && first.keys[0]?.pubkey.equals(relayer) ? gameStepOf(first) : null;
  if (step) return planGameStep(first, step, relayer, null);
  if (ixs.length > MAX_GAME_IXS) throw new RuleError("bad-shape", "Too many instructions.");
  const signers = new Map<string, PublicKey>();
  for (const ix of ixs) {
    if (!ix.programId.equals(program)) throw new RuleError("bad-shape", "A Game transaction calls one Game.");
    if (ix.data.length > MAX_DATA_BYTES) throw new RuleError("too-large", "Instruction data is too large.");
    for (const k of ix.keys) {
      if (k.pubkey.equals(relayer)) throw new RuleError("relayer-in-accounts", "The relayer is never an account of a Game instruction.");
      if (k.isSigner) {
        if (!k.pubkey.equals(player)) throw new RuleError("bad-signer", "Only the Player signs a Game instruction.");
        signers.set(k.pubkey.toBase58(), k.pubkey);
      }
    }
  }
  return { kind: "game", names: ixs.map(() => "game"), class: "continue", spend: NONE, cu: 400_000, obligations: [], pair: null, signers: [...signers.values()], seatSigners: [], playerSigns: false, onboarding: false, invite: false, noGemas: false, entries: [], opens: [] };
}

/**
 * Accepts the instructions of one sponsored transaction or throws a RuleError. `isGame` says whether a program is a
 * listed Game (the service answers from the registry).
 */
export function planTransaction(ixs: Ix[], ctx: { relayer: PublicKey; player: PublicKey; isGame: (program: PublicKey) => boolean; inviteKey?: PublicKey }): Plan {
  if (ixs.length === 0) throw new RuleError("bad-shape", "A sponsored transaction has at least one instruction.");
  if (ixs.some((i) => i.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID))) return planCashOut(ixs, ctx.relayer, ctx.inviteKey);
  if (ixs.some((i) => i.programId.equals(RAILCAR_ID))) return planRailcar(ixs, ctx.relayer, ctx.player, ctx.isGame);
  const isCore = (i: Ix) => i.programId.equals(CORE_ID);
  if (ixs.every(isCore)) return planCore(ixs, ctx.relayer, ctx.inviteKey);
  // [open_tournament × 0 to 3, a Game's finalize]: the Tournaments the public settle credits are opened first.
  const last = ixs[ixs.length - 1];
  const head = ixs.slice(0, -1);
  if (head.length > 0 && head.length <= MAX_OPENS && head.every((i) => isCore(i) && coreName(i) === "open_tournament") && !isCore(last) && ctx.isGame(last.programId)) {
    const prefix = planCore(head, ctx.relayer, ctx.inviteKey, true);
    const step = last.keys[0]?.pubkey.equals(ctx.relayer) ? gameStepOf(last) : null;
    if (!step) throw new RuleError("bad-shape", "Tournaments open only in front of a Game's finalize.");
    return planGameStep(last, step, ctx.relayer, prefix);
  }
  if (ixs.some(isCore)) throw new RuleError("bad-shape", "A Game's instructions do not travel with Tesoro Core's.");
  if (ctx.isGame(ixs[0].programId)) return planGame(ixs, ctx.relayer, ctx.player);
  throw new RuleError("unknown-program", "That program is not one we pay for.");
}
