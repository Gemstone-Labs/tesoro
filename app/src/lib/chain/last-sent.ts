import "./polyfill";
import { TxExpiredError, TxFailedError, txOutcome, type TxOutcome } from "@/games/block-puzzle/tx";
import { browserStore, keepSafe, readSafe } from "@/lib/storage";
import { getChain } from "./client";
import { newNonce } from "./signed-request";
import { sentOutcome, type SentCopy } from "./sponsor-client";

/** What a purchase or cash-out that can no longer land says: the wallet pays for the next one (`Sending.walletPays`). */
export const NEVER_LANDED = "That didn’t go through, so nothing was taken. If you try again, your wallet pays the network fee.";

/**
 * The last purchase, cash-out and entry each wallet sent, kept in the browser from just before the send until it has an outcome. A
 * Player can close the sheet, reload or press the button in another tab meanwhile; the next one is sent only once the last is settled.
 * What is kept can only be asked about: the Player's signature is not in it, so nobody can send it.
 */
export type PaidMove = "purchase" | "cash-out";
/** What takes a Player's money or Gemas, and would take it twice when sent again: an entry (a Match, a Challenge, a car) too. */
export type Move = PaidMove | "entry";
/** `tx`: the relayer's transaction, or the signature of one the wallet paid for and the last block height that can hold it. */
export type SentTx = SentCopy | { sig: string; lastValid?: number };
interface Last {
  id: string;
  at: number;
  /**
   * "expired": it can no longer land. "unclear": nobody could say, and it may have landed, so nothing more is sent until the
   * Player is told to check first. After either the wallet pays for the next one: what went wrong may be the server's side.
   */
  state: "sent" | "landed" | "expired" | "unclear";
  /** What the Player asked for, base units; "0" for an entry. */
  amount: string;
  tx?: SentTx;
  /** The Match an entry goes into. */
  match?: string;
}

/** No transaction can still land this long after its send: when nobody can say what became of it, the Player is told to look, and may go on. */
const LEFTOVER_MS = 5 * 60_000;
const LEFTOVER_WAIT_MS = 10_000;
/** The wallet pays only soon after an expired one; later the server is asked again. */
const WALLET_PAYS_MS = 10 * 60_000;
/** Another tab's write is visible here well within this time. */
const OTHER_TABS_MS = 50;
const CHECK = { purchase: "Gemas", "cash-out": "USDC" } as const;
const stillGoing = (move: Move) => new Error(`Your last ${move} is still going through. Wait a minute, then try again.`);
const wentThrough = (move: Move) => new Error(`Your last ${move} went through, so this one was not sent.`);
/** The warning about an unclear one. `note`: which one; whoever shows this passes it back as `warned` with the next press. */
export class CannotTellError extends Error {
  constructor(move: PaidMove, readonly note: string) {
    super(`We can’t tell whether your last ${move} went through. Check your ${CHECK[move]} first. If you try again, your wallet pays the network fee.`);
  }
}

/** Holds what the browser's storage did not take (site data off, storage full): enough for this page, gone with it. */
const page = new Map<string, string>();
const keyOf = (move: Move, wallet: string) => `tesoro:last-${move}:${wallet}`;

const isTx = (tx: unknown): tx is SentTx => {
  const t = (tx ?? {}) as Record<string, unknown>;
  return typeof t.sig === "string" || [t.tx, t.meta, t.mac].every((v) => typeof v === "string");
};
const ENTRY = keyOf("entry", "");
const parse = (text: string | null | undefined): Last | null => JSON.parse(text ?? "null") as Last | null;
/** An entry's record that cannot be read throws: it may name one that is still on its way. */
function read(key: string): Last | null {
  if (key.startsWith(ENTRY)) return page.has(key) ? parse(page.get(key)) : readSafe(key, parse);
  try {
    const v = parse(page.get(key) ?? browserStore()?.getItem(key));
    return v && typeof v.id === "string" && typeof v.at === "number" && /^\d+$/.test(v.amount) && (["landed", "expired", "unclear"].includes(v.state) || (v.state === "sent" && isTx(v.tx))) ? v : null;
  } catch {
    return null;
  }
}
/** `mustKeep`: throws when the browser does not take it, for an entry about to be sent. Else this page remembers it, and a reload asks the chain again. */
function write(key: string, last: Last | null, mustKeep = false): void {
  const text = JSON.stringify(last);
  if (mustKeep) {
    keepSafe(key, text);
    page.delete(key);
    return;
  }
  try {
    const store = browserStore();
    if (!store) throw new Error("no storage");
    store.setItem(key, text);
    page.delete(key);
  } catch {
    page.set(key, text);
  }
}

/** Whether this wallet's last `move` still needs an outcome, or a warning other than the one already shown (`warned`). */
export function isUnsettled(move: Move, wallet: string, warned?: string): boolean {
  const last = read(keyOf(move, wallet));
  return last?.state === "sent" || (last?.state === "unclear" && last.id !== warned);
}

/**
 * Waits for the outcome of this wallet's last `move`, if it has none yet. Throws what to tell the Player while nobody can say:
 * for an unclear one every time, until the caller says it has shown that warning (`warned`). An entry has no such warning: once it can
 * no longer land, its Match says whether it did. `isIn`: whether the Player is in that Match; it throws when that cannot be read, and then nothing is settled.
 */
export async function settleLast(move: Move, wallet: string, warned?: string, isIn?: (match: string) => Promise<boolean>): Promise<{ result: "none" | Exclude<TxOutcome, "unknown">; amount: bigint; match?: string }> {
  const key = keyOf(move, wallet);
  const last = read(key);
  if (move !== "entry" && last?.state === "unclear" && last.id !== warned) throw new CannotTellError(move, last.id);
  if (last?.state !== "sent" || !last.tx) return { result: "none", amount: 0n };
  // Either way round: a clock that was set back must not hold the Player up either.
  const leftover = Math.abs(Date.now() - last.at) > LEFTOVER_MS;
  const { tx, match } = last;
  const wait = leftover ? LEFTOVER_WAIT_MS : undefined;
  const seen = match && (await isIn?.(match).catch(() => false));
  let outcome: TxOutcome = seen ? "landed" : "sig" in tx ? await txOutcome(getChain().base, tx.sig, tx.lastValid, wait) : (await sentOutcome(tx, wait)).outcome;
  if (outcome === "unknown" && leftover && match && (await isIn?.(match))) outcome = "landed";
  const settle = (to: Last | null) => {
    if (read(key)?.id === last.id) write(key, to);
  };
  if (outcome === "failed" || (move === "entry" && outcome === "unknown" && leftover)) settle(null);
  else if (outcome !== "unknown" || leftover) settle({ id: last.id, at: Date.now(), state: outcome === "unknown" ? "unclear" : outcome, amount: last.amount });
  if (outcome === "unknown") {
    if (!leftover) throw stillGoing(move);
    if (move !== "entry") throw new CannotTellError(move, last.id);
    return { result: "none", amount: 0n, match };
  }
  return { result: outcome, amount: BigInt(last.amount), match };
}

export interface Paid {
  move: Move;
  /** Left out for an entry. */
  amount?: bigint;
  warned?: string;
  /** The Match an entry goes into. */
  match?: string;
}
export interface Sending {
  /** Called with each transaction just before it goes out. Throws when another tab's went first: this one must not be sent. */
  before(tx: SentTx): Promise<void>;
  /** The last one never went out, or can no longer land. */
  unsent(): void;
  /** The one before it expired a moment ago, or is unclear and the Player was warned: the wallet pays this time. */
  walletPays: boolean;
}

/**
 * Runs `send` for one purchase, cash-out or entry, after this wallet's last one has an outcome, and remembers what it sends until that
 * has one. `warned`: the unclear one this Player was just warned about (`CannotTellError.note`).
 */
export async function sendAfterLast<T>({ move, amount = 0n, warned, match }: Paid, wallet: string, send: (s: Sending) => Promise<T>): Promise<T> {
  const key = keyOf(move, wallet);
  const id = newNonce();
  if ((await settleLast(move, wallet, warned)).result === "landed") throw wentThrough(move);
  const before = read(key);
  const unclear = before?.state === "unclear" && before.id === warned;
  const walletPays = unclear || (before?.state === "expired" && Math.abs(Date.now() - before.at) < WALLET_PAYS_MS);
  // Once: when the wallet does not pay after all, the press after that asks the server again.
  if (unclear || before?.state === "expired") write(key, null);
  const mine = () => read(key)?.id === id;
  const end = (to: Last | null) => {
    if (mine()) write(key, to);
  };
  const giveWay = () => {
    const last = read(key);
    // Another tab's, sent while this one was being signed.
    if (last && last.id !== id && (last.state === "sent" || last.id !== before?.id)) throw last.state === "landed" ? wentThrough(move) : stillGoing(move);
  };
  try {
    const sent = await send({
      before: async (tx) => {
        giveWay();
        write(key, { id, at: Date.now(), state: "sent", amount: amount.toString(), tx, match }, move === "entry");
        // Two tabs can write at the same moment. The later write is the one both then read, and only its tab goes on.
        await new Promise((r) => setTimeout(r, OTHER_TABS_MS));
        if (!mine()) throw stillGoing(move);
      },
      unsent: () => end(null),
      walletPays,
    });
    end({ id, at: Date.now(), state: "landed", amount: amount.toString() });
    return sent;
  } catch (e) {
    // Nothing it did is on chain. Any other error leaves it open: it may still land.
    if (e instanceof TxFailedError) end(null);
    // An entry's next one is asked of the server again: it has its own way to the wallet paying.
    if (move === "entry" && e instanceof TxExpiredError) end(null);
    if (move === "entry" || !(e instanceof TxExpiredError)) throw e;
    end({ id, at: Date.now(), state: "expired", amount: amount.toString() });
    throw new TxExpiredError(NEVER_LANDED, { cause: e });
  }
}
