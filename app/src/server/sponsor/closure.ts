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
  const candidates = await store.closureCandidates(limit);
  if (!candidates.length) return 0;
  const keys = candidates.flatMap((c) => [new PublicKey(c.key), new PublicKey(c.seed.account)]);
  const read = await chain.accountsTogether(keys);
  let released = 0;
  for (const [i, ref] of candidates.entries()) {
    const address = read[2 * i], next = nextMatchOf(read[2 * i + 1]);
    if (address && address.owner.equals(CORE_ID)) continue;
    if (next === null || next <= BigInt(ref.seed.n)) continue;
    released += Number(await store.releaseClosed({ key: ref.key, generation: ref.generation }));
  }
  return released;
}
