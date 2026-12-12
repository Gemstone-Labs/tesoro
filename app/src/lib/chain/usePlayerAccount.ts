"use client";

import { useCallback } from "react";
import type { PlayerAccount } from "./player-account";
import { withTimeout } from "./timeout";
import { refreshShared, useSharedQuery } from "./useRecentSettled";

const READ_MS = 25_000;
const EXISTS_MS = 8_000;

async function read(key: string): Promise<PlayerAccount> {
  const fixture = await import("./fixture");
  if (fixture.demoMode()) return fixture.demoPlayerAccount(key);
  const [{ PublicKey }, { accountExists, fetchAccountMatches }, { playedRows, playedRowsFromHistory }, { fetchAllHistory }] = await Promise.all([
    import("@solana/web3.js"),
    import("./read"),
    import("./player-account"),
    import("./history-client"),
  ]);
  const address = new PublicKey(key);
  // The finished Matches come from the Match history, the live ones from the chain. Without a history (a dev machine) the chain's Matches stand in.
  const [{ played }, history] = await Promise.all([withTimeout(fetchAccountMatches(address), READ_MS), fetchAllHistory(key)]);
  const rows = history ? playedRowsFromHistory(history) : playedRows(played);
  const exists = played.length > 0 || rows.length > 0 || (await withTimeout(accountExists(address), EXISTS_MS));
  return { exists, played, rows };
}

/** Any Player's Account by its key, from Solana devnet (public read, works signed out). Shared and polled like the Lobby feeds. */
export function usePlayerAccount(key: string | null) {
  const fetch = useCallback(() => read(key as string), [key]);
  const id = key ? `account:${key}` : null;
  const q = useSharedQuery(id, fetch);
  const refresh = useCallback(() => {
    if (id) refreshShared(id);
  }, [id]);
  return { ...q, refresh };
}
