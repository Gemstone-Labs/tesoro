import { newNonce } from "@/lib/chain/signed-request";
import { quickPlaySettingOf, type QuickPlaySetting } from "@/lib/quick-play-setting";
import { fetchInTime } from "@/lib/time-limit";

/** A Player's Quick play setting as read from the server. Only a read that succeeded is `ready`; a failed one never becomes the default. */
export type QuickPlayRead = { status: "loading" } | { status: "ready"; setting: QuickPlaySetting } | { status: "failed"; error: string };

/** The server's side: what the Player saved (null when nothing), and a save that returns what was stored. */
export interface QuickPlayRemote {
  get(address: string): Promise<QuickPlaySetting | null>;
  set(address: string, setting: QuickPlaySetting): Promise<QuickPlaySetting | null>;
}

const AGAIN = "That didn’t go through. Try again in a moment.";
const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : AGAIN);

/** /api/quick-play with the sign-in's own tokens (the identity token shows the wallet is the Player's), so the wallet is never asked. */
export function quickPlayRemote(auth: { getAccessToken: () => Promise<string | null>; getIdentityToken: () => Promise<string | null> }): QuickPlayRemote {
  const call = async (step: "get" | "set", address: string, setting?: QuickPlaySetting) => {
    const [token, identity] = await Promise.all([auth.getAccessToken().catch(() => null), auth.getIdentityToken().catch(() => null)]);
    const res = await fetchInTime("/api/quick-play", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(identity ? { "privy-id-token": identity } : {}) },
      body: JSON.stringify({ auth: { step, address, ts: Date.now(), nonce: newNonce() }, ...setting }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error ?? AGAIN);
    return (json.setting ?? null) as QuickPlaySetting | null;
  };
  return { get: (address) => call("get", address), set: (address, setting) => call("set", address, setting) };
}

const LOADING: QuickPlayRead = { status: "loading" };

/** One read per wallet per page load; a failed read stays failed until `retry`, and a save replaces the read. */
export function createQuickPlayStore() {
  const reads = new Map<string, QuickPlayRead>();
  const listeners = new Set<() => void>();
  const put = (address: string, r: QuickPlayRead) => {
    reads.set(address, r);
    listeners.forEach((l) => l());
  };
  const fetchFrom = (address: string, remote: QuickPlayRemote) => {
    put(address, LOADING);
    remote.get(address).then(
      (s) => put(address, { status: "ready", setting: quickPlaySettingOf(s) }),
      (e) => put(address, { status: "failed", error: messageOf(e) }),
    );
  };
  return {
    subscribe(l: () => void) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    read: (address: string): QuickPlayRead => reads.get(address) ?? LOADING,
    load(address: string, remote: QuickPlayRemote) {
      if (!reads.has(address)) fetchFrom(address, remote);
    },
    retry(address: string, remote: QuickPlayRemote) {
      if (reads.get(address)?.status === "failed") fetchFrom(address, remote);
    },
    async save(address: string, setting: QuickPlaySetting, remote: QuickPlayRemote) {
      if (reads.get(address)?.status !== "ready") throw new Error("Your Quick play Games haven’t loaded yet. Try again in a moment.");
      put(address, { status: "ready", setting: quickPlaySettingOf(await remote.set(address, setting)) });
    },
  };
}
