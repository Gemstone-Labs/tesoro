/**
 * "Check the draw": from a Tournament's randomness, its TXP total and plan and its sealed TXP records, recompute where every
 * prize landed and who it went to, by the published rule (`rules.ts`, the same bytes as `crates/tournament_rules`). The keeper
 * uses the same code to pick the record each `resolve_big` and `pay_small` must name, and the page to check the chain's answer.
 */
import bs58 from "bs58";
import { drawnPoint, drawnPointPreimage, prizeNumber, type PrizePlan } from "./rules";

/** sha256 with Web Crypto: the browser, Node and the keeper all have it. */
export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>));
}

/** ORAO's 64-byte answer becomes the draw's randomness by sha256 (`draw_from_orao`). */
export const oraoRandomness = (answer: Uint8Array) => sha256(answer);

export type PrizeKind = "grand" | "big" | "small";

export interface PlannedPrize {
  kind: PrizeKind;
  /** Big prizes count from 0 (big prize 1 is index 0); small prizes from 0. */
  index: number;
  /** The number the drawn point hashes (grand 0, big 1..bigCount, then small). */
  number: number;
  /** `resolve_big`'s prize argument (0 grand, then 1..bigCount); `pay_small`'s for small prizes. */
  arg: number;
  amount: bigint;
}

/** Every prize the plan promises, grand first, then the big prizes, then the small ones. */
export function plannedPrizes(plan: PrizePlan): PlannedPrize[] {
  const out: PlannedPrize[] = [];
  const add = (kind: PrizeKind, index: number, arg: number, amount: bigint) => {
    const number = prizeNumber(plan, { kind, index });
    if (number !== null) out.push({ kind, index, number, arg, amount });
  };
  add("grand", 0, 0, plan.grand);
  for (let i = 0; i < plan.bigCount; i++) add("big", i, i + 1, plan.bigEach);
  for (let k = 0; k < plan.smallCount; k++) add("small", k, k, plan.smallPrize);
  return out;
}

/** The point prize `number` lands on (attempt 0: every prize is drawn once); null when there is no TXP. */
export async function pointOf(programId: Uint8Array, n: bigint, randomness: Uint8Array, totalTxp: bigint, number: number): Promise<bigint | null> {
  return drawnPoint(await sha256(drawnPointPreimage(programId, n, randomness, number, 0)), totalTxp);
}

export interface SealedRecord {
  /** The TXP record's address (base58). */
  address: string;
  /** Its TesoroAccount (base58). */
  account: string;
  txp: bigint;
  sealedStart: bigint;
  excluded: boolean;
}

type Allocation = Pick<SealedRecord, "account" | "sealedStart" | "txp">;
const byStart = (a: Allocation, b: Allocation) => (a.sealedStart < b.sealedStart ? -1 : a.sealedStart > b.sealedStart ? 1 : 0);

/** The chain hashes only the allocation. Review can change exclusions after the seal. */
export const recordsDigest = (records: readonly Allocation[]) => hashLine([...records].sort(byStart));

async function hashLine(line: readonly Allocation[]): Promise<Uint8Array> {
  const input = new Uint8Array(80);
  const view = new DataView(input.buffer);
  for (const r of line) {
    const account = bs58.decode(r.account);
    if (account.length !== 32 || r.txp <= 0n || r.txp >= 1n << 64n || r.sealedStart < 0n || r.sealedStart >= 1n << 64n) {
      throw new Error("Invalid sealed record.");
    }
    input.set(account, 32);
    view.setBigUint64(64, r.sealedStart, true);
    view.setBigUint64(72, r.txp, true);
    input.set(await sha256(input));
  }
  return input.slice(0, 32);
}

/** Records sorted by where sealing laid them, for `covering`. Records with no TXP cover nothing and are dropped. */
export const lineOf = <R extends SealedRecord>(records: R[]): R[] => records.filter((r) => r.txp > 0n).sort(byStart);

/** The record whose stretch `start ≤ point < start + txp` holds `point`, from a `lineOf` list; null when none does. */
export function covering<R extends SealedRecord>(line: R[], point: bigint): R | null {
  let [lo, hi] = [0, line.length - 1];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = line[mid];
    if (point < r.sealedStart) hi = mid - 1;
    else if (point >= r.sealedStart + r.txp) lo = mid + 1;
    else return r;
  }
  return null;
}

export interface DrawnPrize extends PlannedPrize {
  point: bigint;
  /** The record covering the point; null only if the records given do not cover the whole line. */
  record: SealedRecord | null;
  /**
   * Where the rule sends the prize: `winner` (the record's Account), or `rollover` because the record is excluded or, for a big
   * prize, its Account already won an earlier big prize of this Tournament.
   */
  to: "winner" | "rollover";
}

export interface DrawInput {
  programId: Uint8Array;
  n: bigint;
  randomness: Uint8Array;
  totalTxp: bigint;
  plan: PrizePlan;
}

/** Every prize's point, covering record and destination, in prize order. */
export async function recomputeDraw(d: DrawInput, records: SealedRecord[]): Promise<DrawnPrize[]> {
  const line = lineOf(records);
  const bigWinners = new Set<string>();
  const out: DrawnPrize[] = [];
  for (const p of plannedPrizes(d.plan)) {
    const point = await pointOf(d.programId, d.n, d.randomness, d.totalTxp, p.number);
    if (point === null) continue;
    const record = covering(line, point);
    let to: DrawnPrize["to"] = !record || record.excluded ? "rollover" : "winner";
    if (p.kind !== "small" && record && to === "winner") {
      if (bigWinners.has(record.account)) to = "rollover";
      else bigWinners.add(record.account);
    }
    out.push({ ...p, point, record, to });
  }
  return out;
}

/** The line is whole when the records laid end to end run from 0 to `totalTxp` with no gap or overlap. */
export const lineIsWhole = (records: readonly Allocation[], totalTxp: bigint) => wholeLine(records, totalTxp) !== null;

function wholeLine(records: readonly Allocation[], totalTxp: bigint): Allocation[] | null {
  const line = [...records].sort(byStart);
  let at = 0n;
  for (const r of line) {
    if (r.txp <= 0n || r.sealedStart !== at) return null;
    at += r.txp;
  }
  return at === totalTxp ? line : null;
}

/** The keeper and browser accept exactly the same allocation. Check coverage before hashing. */
export async function verifyRecords(records: readonly Allocation[], seal: { totalTxp: bigint; recordsDigest: Uint8Array }) {
  const line = wholeLine(records, seal.totalTxp);
  if (!line) return { whole: false, verified: false };
  try {
    const digest = await hashLine(line);
    const verified = digest.length === seal.recordsDigest.length && digest.every((byte, i) => byte === seal.recordsDigest[i]);
    return { whole: true, verified };
  } catch {
    // A malformed Account in an untrusted copy cannot match the seal.
    return { whole: true, verified: false };
  }
}
