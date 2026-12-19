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
 * Gives back the float of sponsored Matches that were closed, whoever closed them (the keeper, the winner's page, a Player paying
 * their own fee): every hold is checked, page by page, until the last page or until `enough` says the float now fits. A hold goes
 * only when its address holds no Core account and the opener Account's `next_match` is past the number in the address: the program
 * made the address once and cannot make it again. The address and the Account are read in one call, so a creation that lands
 * between two reads cannot look like a close.
 */
export async function releaseClosedHolds(store: ClosureStore, chain: ClosureReads, enough: () => Promise<boolean> = async () => false, limit = 50): Promise<number> {
  // Each walk pages through every hold with its own cursor, so walks running at the same time cannot skip holds for each other.
  let after: string | null = null;
  let released = 0;
  for (;;) {
    const page = await store.closurePage(after, limit);
    if (!page.length) return released;
    const keys = page.flatMap((c) => [new PublicKey(c.key), new PublicKey(c.seed.account)]);
    const read = await chain.accountsTogether(keys);
    let now = 0;
    for (const [i, ref] of page.entries()) {
      const address = read[2 * i], next = nextMatchOf(read[2 * i + 1]);
      if (address && address.owner.equals(CORE_ID)) continue;
      if (next === null || next <= BigInt(ref.seed.n)) continue;
      now += Number(await store.releaseClosed({ key: ref.key, generation: ref.generation }));
    }
    released += now;
    if (page.length < limit || (now > 0 && (await enough()))) return released;
    after = page[page.length - 1].key;
  }
}
