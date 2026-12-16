import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { BPF_LOADER_UPGRADEABLE, programDataOf } from "./kit.ts";

/**
 * Reading the executable a layer serves, against a HARD deadline (an absolute time in ms): no read starts after it, an
 * outstanding read is abandoned at it, and a read that completes after it never counts, even if it matches.
 * A very small --wait-secs can therefore fail on a slow RPC; there is no first-read allowance.
 */

export const LOADER_V4 = "LoaderV411111111111111111111111111111111111";
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** `p`, or a rejection when `deadline` passes first (or has already passed). */
export function within<T>(p: Promise<T>, deadline: number, clock: Clock = realClock): Promise<T> {
  const remaining = deadline - clock.now();
  if (remaining <= 0) {
    p.catch(() => undefined);
    return Promise.reject(new Error("deadline passed before the read started"));
  }
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`read abandoned at the deadline (${remaining} ms left when it started)`)), remaining);
  });
  p.catch(() => undefined);
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export interface ServedElf {
  sha: string;
  sbpf: number;
  loader: string;
}
export interface AccountReader {
  getAccountInfo(key: PublicKey): Promise<{ owner: PublicKey; data: Buffer } | null>;
}

/**
 * The first `length` ELF bytes of `program` as `conn` serves them. The base layer holds a Program account that points at
 * ProgramData (ELF after its 45-byte header); a rollup holds the program itself as a LoaderV4 account (ELF from byte 0,
 * or after a 48-byte header). Null when the layer serves no such executable. Both account reads are bounded by `deadline`.
 */
export async function servedElf(conn: AccountReader, program: PublicKey, length: number, deadline: number, clock: Clock = realClock): Promise<ServedElf | null> {
  const info = await within(conn.getAccountInfo(program), deadline, clock);
  if (!info) return null;
  let data: Buffer;
  let offset: number;
  const loader = info.owner.toBase58();
  if (info.owner.equals(BPF_LOADER_UPGRADEABLE)) {
    if (info.data.length !== 36 || !new PublicKey(info.data.subarray(4, 36)).equals(programDataOf(program))) return null;
    const pd = await within(conn.getAccountInfo(programDataOf(program)), deadline, clock);
    if (!pd) return null;
    data = pd.data;
    offset = 45;
  } else if (loader === LOADER_V4) {
    data = info.data;
    offset = data.subarray(0, 4).equals(ELF_MAGIC) ? 0 : 48;
  } else return null;
  if (data.length < offset + length || !data.subarray(offset, offset + 4).equals(ELF_MAGIC)) return null;
  const elf = data.subarray(offset, offset + length);
  return { sha: createHash("sha256").update(elf).digest("hex"), sbpf: elf.readUInt32LE(0x30), loader };
}

export interface ReadUntilResult<T> {
  value: T | null;
  ok: boolean;
  error: string;
  reads: number;
}

/**
 * Calls `read(deadline)` until its value satisfies `matches` or the HARD `deadline` passes. A value that arrives after
 * the deadline is discarded (checked after every awaited read, before the match is accepted); an error is retried inside
 * the deadline like a mismatch; the sleep between reads is cut to the time left.
 */
export async function readUntil<T>(opts: { read: (deadline: number) => Promise<T | null>; matches: (v: T) => boolean; deadline: number; pollMs?: number; clock?: Clock }): Promise<ReadUntilResult<T>> {
  const clock = opts.clock ?? realClock;
  const poll = opts.pollMs ?? 5000;
  let value: T | null = null;
  let error = "";
  let reads = 0;
  for (;;) {
    if (clock.now() >= opts.deadline) break; // no read starts at or after the deadline
    reads++;
    try {
      value = await within(opts.read(opts.deadline), opts.deadline, clock);
      error = "";
    } catch (e) {
      value = null;
      error = e instanceof Error ? e.message : String(e);
    }
    if (clock.now() > opts.deadline) {
      if (value !== null) error = "the read completed after the deadline and was discarded";
      value = null;
      break;
    }
    if (value !== null && opts.matches(value)) return { value, ok: true, error: "", reads };
    const nap = Math.min(poll, opts.deadline - clock.now());
    if (nap <= 0) break;
    await clock.sleep(nap);
  }
  return { value, ok: false, error, reads };
}
