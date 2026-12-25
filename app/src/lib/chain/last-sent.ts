import "./polyfill";
import { TxExpiredError, TxFailedError, txOutcome, type TxOutcome } from "@/games/block-puzzle/tx";
import { browserStore } from "@/lib/storage";
import { getChain } from "./client";
import { newNonce } from "./signed-request";
import { sentOutcome, type SentCopy } from "./sponsor-client";

/**
 * The last purchase and cash-out each wallet sent, kept in the browser from just before the send until it has an outcome. A
 * Player can close the sheet, reload or press the button in another tab meanwhile; the next one is sent only once the last is settled.
 * What is kept can only be asked about: the Player's signature is not in it, so nobody can send it.
 */
export type PaidMove = "purchase" | "cash-out";
/** `tx`: the relayer's transaction, or the signature of one the wallet paid for and the last block height that can hold it. */
export type SentTx = SentCopy | { sig: string; lastValid?: number };
interface Last {
  id: string;
  at: number;
  /**
   * "expired": it can no longer land. "unclear": nobody could say, and it may have landed, so the Player was told to check first.
   * After either the wallet pays for the next one: what went wrong may be the server's side.
   */
  state: "sent" | "landed" | "expired" | "unclear";
  /** What the Player asked for, base units. */
  amount: string;
  tx?: SentTx;
}

/** No transaction can still land this long after its send: when nobody can say what became of it, the Player is told to look, and may go on. */
const LEFTOVER_MS = 5 * 60_000;
const LEFTOVER_WAIT_MS = 10_000;
/** The wallet pays only soon after an expired or unclear one; later the server is asked again. */
const WALLET_PAYS_MS = 10 * 60_000;
/** Another tab's write is visible here well within this time. */
const OTHER_TABS_MS = 50;
const CHECK = { purchase: "Gemas", "cash-out": "USDC" } as const;
const stillGoing = (move: PaidMove) => new Error(`Your last ${move} is still going through. Wait a minute, then try again.`);
const wentThrough = (move: PaidMove) => new Error(`Your last ${move} went through, so this one was not sent.`);
const cannotTell = (move: PaidMove) => new Error(`We can’t tell whether your last ${move} went through. Check your ${CHECK[move]} first. If you try again, your wallet pays the network fee.`);

/** Holds what the browser's storage did not take (site data off, storage full): enough for this page, gone with it. */
const page = new Map<string, string>();
const keyOf = (move: PaidMove, wallet: string) => `tesoro:last-${move}:${wallet}`;

const isTx = (tx: unknown): tx is SentTx => {
  const t = (tx ?? {}) as Record<string, unknown>;
  return typeof t.sig === "string" || [t.tx, t.meta, t.mac].every((v) => typeof v === "string");
};
function read(key: string): Last | null {
  try {
    const v = JSON.parse(page.get(key) ?? browserStore()?.getItem(key) ?? "null") as Last | null;
    return v && typeof v.id === "string" && typeof v.at === "number" && /^\d+$/.test(v.amount) && (["landed", "expired", "unclear"].includes(v.state) || (v.state === "sent" && isTx(v.tx))) ? v : null;
  } catch {
    return null;
  }
}
function write(key: string, last: Last | null): void {
  const text = JSON.stringify(last);
  try {
    const store = browserStore();
    if (!store) throw new Error("no storage");
    store.setItem(key, text);
    page.delete(key);
  } catch {
    page.set(key, text);
  }
}

/** Whether this wallet's last `move` was sent and has no outcome yet. */
export const isUnsettled = (move: PaidMove, wallet: string): boolean => read(keyOf(move, wallet))?.state === "sent";

/** Waits for the outcome of this wallet's last `move`, if it has none yet. Throws what to tell the Player while nobody can say. */
export async function settleLast(move: PaidMove, wallet: string): Promise<{ result: "none" | Exclude<TxOutcome, "unknown">; amount: bigint }> {
  const key = keyOf(move, wallet);
  const last = read(key);
  if (last?.state !== "sent" || !last.tx) return { result: "none", amount: 0n };
  // Either way round: a clock that was set back must not hold the Player up either.
  const leftover = Math.abs(Date.now() - last.at) > LEFTOVER_MS;
  const { tx } = last;
  const wait = leftover ? LEFTOVER_WAIT_MS : undefined;
  const outcome = "sig" in tx ? await txOutcome(getChain().base, tx.sig, tx.lastValid, wait) : (await sentOutcome(tx, wait)).outcome;
  const settle = (to: Last | null) => {
    if (read(key)?.id === last.id) write(key, to);
  };
  if (outcome === "failed") settle(null);
  else if (outcome !== "unknown" || leftover) settle({ id: last.id, at: Date.now(), state: outcome === "unknown" ? "unclear" : outcome, amount: last.amount });
  if (outcome === "unknown") throw leftover ? cannotTell(move) : stillGoing(move);
  return { result: outcome, amount: BigInt(last.amount) };
}

export interface Sending {
  /** Called with each transaction just before it goes out. Throws when another tab's went first: this one must not be sent. */
  before(tx: SentTx): Promise<void>;
  /** The last one never went out, or can no longer land. */
  unsent(): void;
  /** The one before it expired or stayed unclear a moment ago: the wallet pays this time. */
  walletPays: boolean;
}

/** Runs `send` for one purchase or cash-out, after this wallet's last one has an outcome, and remembers what it sends until that has one. */
export async function sendAfterLast(move: PaidMove, wallet: string, amount: bigint, send: (s: Sending) => Promise<string>): Promise<string> {
  const key = keyOf(move, wallet);
  const id = newNonce();
  if ((await settleLast(move, wallet)).result === "landed") throw wentThrough(move);
  const before = read(key);
  const lost = before?.state === "expired" || before?.state === "unclear";
  const walletPays = lost && Math.abs(Date.now() - before.at) < WALLET_PAYS_MS;
  // Once: when the wallet does not pay after all, the press after that asks the server again.
  if (lost) write(key, null);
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
    const sig = await send({
      before: async (tx) => {
        giveWay();
        write(key, { id, at: Date.now(), state: "sent", amount: amount.toString(), tx });
        // Two tabs can write at the same moment. The later write is the one both then read, and only its tab goes on.
        await new Promise((r) => setTimeout(r, OTHER_TABS_MS));
        if (!mine()) throw stillGoing(move);
      },
      unsent: () => end(null),
      walletPays,
    });
    end({ id, at: Date.now(), state: "landed", amount: amount.toString() });
    return sig;
  } catch (e) {
    // Nothing it did is on chain. Any other error leaves it open: it may still land.
    if (e instanceof TxFailedError) end(null);
    if (e instanceof TxExpiredError) end({ id, at: Date.now(), state: "expired", amount: amount.toString() });
    throw e;
  }
}
