"use client";

import { useEffect, useMemo, useState } from "react";
import { useAccount } from "@/lib/account";
import { accountHistory, type HistoryRow } from "./history";
import { fetchAllHistory } from "./history-client";
import { finishedRows } from "./my-history";

const SHARE_MS = 10_000;
// Every tile and panel of one page reads the same history: one request serves them.
let shared: { key: string; at: number; rows: Promise<HistoryRow[] | null> } | null = null;

function readHistory(key: string) {
  if (shared?.key !== key || Date.now() - shared.at > SHARE_MS) shared = { key, at: Date.now(), rows: fetchAllHistory(key) };
  return shared.rows;
}

/** The signed-in Account's finished Matches (see `finishedRows`); null until they are read. */
export function useMyHistory(): HistoryRow[] | null {
  const { snapshot } = useAccount();
  const key = snapshot?.accountKey.toBase58() ?? null;
  const [history, setHistory] = useState<{ key: string; rows: HistoryRow[] | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    let on = true;
    void readHistory(key).then((rows) => on && setHistory({ key, rows }));
    return () => {
      on = false;
    };
  }, [key]);
  return useMemo(() => {
    if (!snapshot) return null;
    return finishedRows(history?.key === key ? history.rows : undefined, snapshot.matchesLoaded ? accountHistory(snapshot.matches, snapshot.funded) : null);
  }, [snapshot, history, key]);
}
