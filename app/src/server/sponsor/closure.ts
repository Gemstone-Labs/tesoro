import { PublicKey } from "@solana/web3.js";
import { decodeAccount } from "@/lib/chain/core/state";
import { CORE_ID } from "./rules";
import type { ClosureStore } from "./completion";

export interface ClosureReads {
  /** One getMultipleAccounts call at finalized commitment: every answer is from the same slot. */
  accountsTogether(keys: PublicKey[]): Promise<({ owner: PublicKey; data: Uint8Array } | null)[]>;
}

/** The opener Account's `next_match`, or null when the Account is gone or is not a tesoro_core Account. */
function nextMatchOf(account: { owner: PublicKey; data: Uint8Array } | null): bigint | null {
  if (!account || !account.owner.equals(CORE_ID)) return null;
  try {
    return decodeAccount(account.data).nextMatch;
  } catch {
    return null;
  }
}

/**
 * Gives back the float of sponsored Matches that were closed, whoever closed them (the keeper, the winner's page, a Player
 * paying their own fee). A hold goes only when its address holds no Core account and the opener Account's `next_match` is past
 * the number in the address: the program made the address once and cannot make it again. The address and the Account are read
 * in one call, so a creation that lands between two reads cannot look like a close.
 */
export async function releaseClosedHolds(store: ClosureStore, chain: ClosureReads, limit = 50): Promise<number> {
  return (await releasePass(store, chain, limit)).released;
}

/** One pass over the `limit` holds checked longest ago: the keys it checked and how many it released. */
async function releasePass(store: ClosureStore, chain: ClosureReads, limit: number): Promise<{ checked: string[]; released: number }> {
  const candidates = await store.closureCandidates(limit);
  if (!candidates.length) return { checked: [], released: 0 };
  const keys = candidates.flatMap((c) => [new PublicKey(c.key), new PublicKey(c.seed.account)]);
  const read = await chain.accountsTogether(keys);
  let released = 0;
  for (const [i, ref] of candidates.entries()) {
    const address = read[2 * i], next = nextMatchOf(read[2 * i + 1]);
    if (address && address.owner.equals(CORE_ID)) continue;
    if (next === null || next <= BigInt(ref.seed.n)) continue;
    released += Number(await store.releaseClosed({ key: ref.key, generation: ref.generation }));
  }
  return { checked: candidates.map((c) => c.key), released };
}

/**
 * Passes of `releaseClosedHolds` until every hold was checked once (a pass comes back short, or with a hold it already saw), at most
 * `maxPasses` of 50: what runs before a refusal, so no closed Match's hold is left behind however many holds there are.
 */
export async function releaseAllClosedHolds(store: ClosureStore, chain: ClosureReads, maxPasses = 20): Promise<number> {
  const LIMIT = 50;
  const seen = new Set<string>();
  let released = 0;
  for (let pass = 0; pass < maxPasses; pass++) {
    const got = await releasePass(store, chain, LIMIT);
    released += got.released;
    if (got.checked.length < LIMIT || got.checked.some((k) => seen.has(k))) break;
    for (const k of got.checked) seen.add(k);
  }
  return released;
}
