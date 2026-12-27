"use client";

import { useCallback, useState } from "react";
import { plainError } from "@/lib/errors";
import { getChain } from "@/lib/chain/client";
import { drawKey, runDrawCheck, type CheckLine, type RecordSource } from "./check";
import type { DrawnPrize } from "./draw-check";
import type { PastTournament } from "./view";
import { fetchInTime } from "@/lib/time-limit";

export type DrawCheck = { state: "idle" | "running" | "done" | "failed"; lines: CheckLine[]; ok?: boolean; error?: string; drawn?: DrawnPrize[] };

async function fetchRecords(n: bigint): Promise<RecordSource> {
  const res = await fetchInTime(`/api/tournament/records?n=${n}`);
  if (!res.ok) throw new Error("The records couldn’t be read.");
  const { from, records } = (await res.json()) as { from: RecordSource["from"]; records: { address: string; account: string; txp: string; sealedStart: string; excluded: boolean }[] };
  return { from, records: records.map((r) => ({ ...r, txp: BigInt(r.txp), sealedStart: BigInt(r.sealedStart) })) };
}

/**
 * "Check the draw" and the reveal share this: recompute every prize in the browser from the chain and the Tournament's records.
 * `run` keeps its identity while `drawKey` does, so the page's poll (a new prize list every time) never starts the check again.
 */
export function useDrawCheck(t: Pick<PastTournament, "n" | "prizes">) {
  const [check, setCheck] = useState<DrawCheck>({ state: "idle", lines: [] });
  const key = drawKey(t.n, t.prizes);
  const [listed, setListed] = useState({ key, n: t.n, prizes: t.prizes });
  if (listed.key !== key) setListed({ key, n: t.n, prizes: t.prizes });
  const run = useCallback(async () => {
    setCheck({ state: "running", lines: [] });
    try {
      const r = await runDrawCheck(getChain().base, BigInt(listed.n), listed.prizes, fetchRecords);
      setCheck({ state: "done", lines: r.lines, ok: r.ok, drawn: r.drawn });
    } catch (e) {
      setCheck({ state: "failed", lines: [], error: plainError(e) });
    }
  }, [listed]);
  return { check, run };
}
