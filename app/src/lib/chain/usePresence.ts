"use client";

import { useEffect } from "react";
import { useAccount } from "@/lib/account";
import { useMatchSigner } from "@/lib/seat/useMatchSigner";
import { tableRefundBy } from "./match-status";
import { keepScreenAwake, startPresenceLoop, touchPresence } from "./presence";
import type { ChainMatch } from "./read";

/** Milliseconds this page should keep saying the opener is here: for good while the Match is open, then while it may still wait for a table; 0 for anybody else. */
export function presenceMs(m: Pick<ChainMatch, "status" | "seat" | "deadline"> | null, nowMs: number): number {
  if (m?.seat !== 0) return 0;
  if (m.status === "open") return Infinity;
  const by = m.status === "active" ? tableRefundBy(m.deadline, nowMs / 1000) : null;
  return by === null ? 0 : Math.max(0, by * 1000 - nowMs);
}

/**
 * While the Player's Match waits for an opponent or a table, touches its lease now, every 15 s and on return to the page, and
 * keeps the screen on. The server gives a Match a table only while its opener is here (the check-in clock then starts, and who
 * misses it loses).
 */
export function useOpenerPresence(m: Pick<ChainMatch, "id" | "status" | "seat" | "deadline"> | null) {
  const { auth } = useAccount();
  const matchKey = m?.id ?? null;
  const { signer } = useMatchSigner(matchKey);
  const getToken = auth.getAccessToken;
  const { status, seat, deadline } = m ?? { status: null, seat: null, deadline: 0 };
  useEffect(() => {
    const left = status === null ? 0 : presenceMs({ status, seat, deadline }, Date.now());
    if (!matchKey || !signer || left <= 0) return;
    const stopTouching = startPresenceLoop(() => touchPresence(signer, getToken, matchKey));
    const letGo = keepScreenAwake();
    const stop = () => {
      stopTouching();
      letGo();
    };
    const timer = left === Infinity ? undefined : setTimeout(stop, left);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [matchKey, status, seat, deadline, signer, getToken]);
}
