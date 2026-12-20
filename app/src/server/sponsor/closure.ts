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

type Enough = () => Promise<boolean>;
type WalkState = {
  epoch: number;
  retryAt: number;
  flight?: { result: Promise<number>; checks: Enough[] };
};

// The production store is a process singleton. Independent stores never share scans.
const walks = new WeakMap<ClosureStore, WalkState>();

export function holdAdded(store: ClosureStore): void {
  const state = walks.get(store);
  if (state) {
    state.epoch++;
    state.retryAt = 0;
  }
}

export async function releaseClosedHolds(store: ClosureStore, chain: ClosureReads, enough: Enough = async () => false, limit = 50, clock = Date.now): Promise<number> {
  const state: WalkState = walks.get(store) ?? { epoch: 0, retryAt: 0 };
  walks.set(store, state);
  if (state.flight) {
    state.flight.checks.push(enough);
    return state.flight.result;
  }
  if (clock() < state.retryAt) return 0;

  const epoch = state.epoch;
  const checks = [enough];
  const result = walk(store, chain, checks, limit);
  state.flight = { result, checks };
  try {
    const released = await result;
    // Early exits always release something. A new hold could sort before our cursor.
    if (released === 0 && epoch === state.epoch) state.retryAt = clock() + 10_000;
    return released;
  } finally {
    state.flight = undefined;
  }
}

/**
 * Gives back the float of sponsored Matches that were closed, whoever closed them (the keeper, the winner's page, a Player paying
 * their own fee): every hold is checked, page by page, until the last page or until the float fits every caller. A hold goes
 * only when its address holds no Core account and the opener Account's `next_match` is past the number in the address: the program
 * made the address once and cannot make it again. The address and the Account are read in one call, so a creation that lands
 * between two reads cannot look like a close.
 */
async function walk(store: ClosureStore, chain: ClosureReads, checks: Enough[], limit: number): Promise<number> {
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
    if (page.length < limit) return released;
    if (now > 0) {
      // Callers can need different amounts. Include callers joining during a balance read.
      let fits = true;
      // Callers joining during these reads are weighed from the next page, so a steady stream of callers cannot hold the walk here.
      for (const enough of checks.slice()) {
        // A caller whose balance read failed does not end the walk for the others: it counts as not fitting.
        if (!(await enough().catch(() => false))) {
          fits = false;
          break;
        }
      }
      if (fits) return released;
    }
    after = page[page.length - 1].key;
  }
}
