"use client";

import { useEffect, useSyncExternalStore } from "react";
import { onPurchases, purchasesPaused, readPurchases } from "@/lib/chain/purchases";

/** While buying is stopped the page looks this often whether it is on again. */
const LOOK_AGAIN_MS = 60_000;

/**
 * Whether the app's server says buying Gemas is stopped: asked when a screen that sells them opens and when the Player comes back to
 * it. False while nobody could say, since a purchase asks again before anything is sent.
 */
export function usePurchasesPaused(): boolean {
  const paused = useSyncExternalStore(onPurchases, purchasesPaused, () => false);
  useEffect(() => {
    const look = () => void (document.visibilityState === "visible" && readPurchases().catch(() => undefined));
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  useEffect(() => {
    if (!paused) return;
    const timer = setInterval(() => void readPurchases().catch(() => undefined), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [paused]);
  return paused;
}
