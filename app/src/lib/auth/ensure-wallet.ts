"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Creates the Account's embedded wallet once while `want` (signed in without one: Accounts made before a chain family was
 * enabled). Returns a retry when that creation failed, so screens can say so instead of waiting forever; null otherwise.
 */
export function useEnsureWallet(want: boolean, create: () => Promise<unknown>): (() => void) | null {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const tried = useRef(-1);
  useEffect(() => {
    if (!want || tried.current === attempt) return;
    tried.current = attempt;
    create().catch(() => setFailed(true));
  }, [want, attempt, create]);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((a) => a + 1);
  }, []);
  return want && failed ? retry : null;
}
