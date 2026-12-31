"use client";

import { useCallback, useEffect, useState } from "react";
import type { PrizeJson } from "./notices";
import { fetchInTime } from "@/lib/time-limit";

/** Every prize an Account won, over all Tournaments. `prizes` is null until read; `error` when the read failed. */
export function useAccountPrizes(account: string): { prizes: PrizeJson[] | null; error: boolean; retry: () => void } {
  const [state, setState] = useState<{ of: string; prizes: PrizeJson[] | null; error: boolean }>({ of: account, prizes: null, error: false });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    const read = async () => {
      try {
        const res = await fetchInTime(`/api/tournament/prizes?account=${account}`, { signal: ctl.signal });
        if (!res.ok) throw new Error(String(res.status));
        const { prizes } = (await res.json()) as { prizes: PrizeJson[] };
        if (!ctl.signal.aborted) setState({ of: account, prizes, error: false });
      } catch {
        if (!ctl.signal.aborted) setState({ of: account, prizes: null, error: true });
      }
    };
    void read();
    return () => ctl.abort();
  }, [account, attempt]);

  const retry = useCallback(() => {
    setState((s) => ({ ...s, error: false }));
    setAttempt((n) => n + 1);
  }, []);
  return state.of === account ? { prizes: state.prizes, error: state.error, retry } : { prizes: null, error: false, retry };
}
