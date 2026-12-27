"use client";

import { useCallback, useEffect, useState } from "react";
import type { TournamentView } from "./view";
import { fetchInTime } from "@/lib/time-limit";

const POLL_MS = 30_000;
const SHARE_MS = 10_000;

// The top bar and the Tournament page read the same view: one request serves every hook within SHARE_MS.
let shared: { at: number; view: Promise<TournamentView> } | null = null;

/** The shared read of `/api/tournament`. */
export function readView(force = false): Promise<TournamentView> {
  if (!force && shared && Date.now() - shared.at < SHARE_MS) return shared.view;
  const view = fetchInTime("/api/tournament", {}, 25_000).then(async (res) => {
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as TournamentView;
  });
  shared = { at: Date.now(), view };
  view.catch(() => {
    if (shared?.view === view) shared = null;
  });
  return view;
}

/** The Tournament from `/api/tournament`, re-read every 30 s while mounted. Keeps the last good data on an error. */
export function useTournament() {
  const [view, setView] = useState<TournamentView | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async (force = false, alive: () => boolean = () => true) => {
    try {
      const v = await readView(force);
      if (!alive()) return;
      setView(v);
      setError(false);
    } catch {
      if (alive()) setError(true);
    }
  }, []);

  useEffect(() => {
    let on = true;
    const alive = () => on;
    const first = setTimeout(() => void load(false, alive), 0);
    const t = setInterval(() => void load(false, alive), POLL_MS);
    return () => {
      on = false;
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  return { data: view, error, retry: () => void load(true) };
}

/** Seconds on the server's clock, ticking: the countdown does not trust the visitor's clock. */
export function useServerNow(serverNow: number | undefined): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (serverNow === undefined) return;
    const offset = serverNow - Date.now() / 1000;
    const tick = () => setNow(Date.now() / 1000 + offset);
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [serverNow]);
  return now;
}
