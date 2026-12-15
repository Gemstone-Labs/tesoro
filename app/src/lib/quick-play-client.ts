"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useAuth } from "@/lib/auth/context";
import { readIdentityToken } from "@/lib/chain/sponsor-client";
import { newNonce } from "@/lib/chain/signed-request";
import { QUICK_PLAY_DEFAULT, quickPlaySettingOf, type QuickPlaySetting } from "@/lib/quick-play-setting";

/** Client side of app/src/app/api/quick-play: the sign-in alone vouches for the request, so the wallet is never asked. */
async function call(step: "get" | "set", address: string, getToken: () => Promise<string | null>, setting?: QuickPlaySetting): Promise<QuickPlaySetting | null> {
  const [token, identity] = await Promise.all([getToken().catch(() => null), readIdentityToken()]);
  const res = await fetch("/api/quick-play", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(identity ? { "privy-id-token": identity } : {}) },
    body: JSON.stringify({ auth: { step, address, ts: Date.now(), nonce: newNonce() }, ...setting }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "That didn’t go through. Try again in a moment.");
  return json.setting ?? null;
}

/** Per wallet: the setting read (null while reading). One read per wallet per page load; a save replaces it. */
const read = new Map<string, QuickPlaySetting>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export interface QuickPlaySettingState {
  /** What Quick play enters with; the default when signed out or when the read failed. Null while the read is out. */
  setting: QuickPlaySetting | null;
  /** Saves the signed-in Player's setting. Throws a plain message when it did not go through. */
  save: (s: QuickPlaySetting) => Promise<void>;
}

export function useQuickPlaySetting(): QuickPlaySettingState {
  const auth = useAuth();
  const address = auth.status === "signed-in" ? auth.addresses.solana : null;
  const stored = useSyncExternalStore(subscribe, () => (address ? read.get(address) : undefined), () => undefined);

  useEffect(() => {
    if (!address || asked.has(address)) return;
    asked.add(address);
    call("get", address, auth.getAccessToken)
      .then((s) => read.set(address, quickPlaySettingOf(s)))
      .catch(() => read.set(address, QUICK_PLAY_DEFAULT))
      .finally(changed);
  }, [address, auth.getAccessToken]);

  const save = async (s: QuickPlaySetting) => {
    if (!address) throw new Error("Sign in to save Quick play.");
    read.set(address, quickPlaySettingOf(await call("set", address, auth.getAccessToken, s)));
    changed();
  };
  const loading = auth.status === "loading" || (address !== null && stored === undefined);
  return { setting: loading ? null : (stored ?? QUICK_PLAY_DEFAULT), save };
}
