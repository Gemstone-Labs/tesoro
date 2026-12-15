"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useAuth } from "@/lib/auth/context";
import { QUICK_PLAY_DEFAULT, type QuickPlaySetting } from "@/lib/quick-play-setting";
import { createQuickPlayStore, quickPlayRemote, type QuickPlayRead } from "@/lib/quick-play-store";

const store = createQuickPlayStore();
const SIGNED_OUT: QuickPlayRead = { status: "ready", setting: QUICK_PLAY_DEFAULT };
const LOADING: QuickPlayRead = { status: "loading" };

export interface QuickPlaySettingState {
  /** The signed-in Player's setting as read; every Game when signed out. */
  read: QuickPlayRead;
  /** Reads again after a failed read. */
  retry: () => void;
  /** Saves the signed-in Player's setting. Throws a plain message when it did not go through. */
  save: (s: QuickPlaySetting) => Promise<void>;
}

export function useQuickPlaySetting(): QuickPlaySettingState {
  const auth = useAuth();
  const address = auth.status === "signed-in" ? auth.addresses.solana : null;
  const remote = useMemo(() => quickPlayRemote(auth), [auth]);
  const stored = useSyncExternalStore(store.subscribe, () => (address ? store.read(address) : null), () => null);

  useEffect(() => {
    if (address) store.load(address, remote);
  }, [address, remote]);

  const save = async (s: QuickPlaySetting) => {
    if (!address) throw new Error("Sign in to save Quick play.");
    await store.save(address, s, remote);
  };
  const retry = () => {
    if (address) store.retry(address, remote);
  };
  const read = auth.status === "loading" || (auth.status === "signed-in" && !address) ? LOADING : (stored ?? SIGNED_OUT);
  return { read, retry, save };
}
