"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { PublicKey } from "@solana/web3.js";
import { EMPTY_IDENTITY, shownIdentity, type Identity, type NameRecord, type ProfileData } from "./display";
import { fetchInTime } from "@/lib/time-limit";

/**
 * Every Player on screen, by Account key: Profile and .sol names. Requests made in the same
 * moment are read together (two lookups for a whole page); nothing here ever blocks rendering, and a
 * Player whose lookups fail keeps showing as a short key.
 */
const identities = new Map<string, Identity>();
const asked = new Set<string>();
const queue = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
/** Counts every change, so a view over many Players can tell its answer is out of date. */
let version = 0;

const BATCH = 50;
const FLUSH_MS = 40;
const NAMES_TIMEOUT_MS = 12_000;

function emit() {
  version += 1;
  listeners.forEach((l) => l());
}

function put(key: string, patch: Partial<Identity>) {
  const prev = identities.get(key) ?? EMPTY_IDENTITY;
  identities.set(key, { ...prev, ...patch });
}

function settle(keys: string[]) {
  keys.forEach((k) => put(k, { settled: true }));
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Starts reading a Player once per tab. */
export function requestIdentity(key: string) {
  if (asked.has(key) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(key)) return;
  asked.add(key);
  queue.add(key);
  timer ??= setTimeout(flush, FLUSH_MS);
}

/** Re-reads one Player (after saving a Profile). */
export function refreshIdentity(key: string) {
  asked.delete(key);
  requestIdentity(key);
}

/** Shows a Profile right away, before the next read confirms it. */
export function setProfileLocal(key: string, profile: ProfileData) {
  put(key, { profile });
  emit();
}

export async function fetchNames(wallets: string[]): Promise<{ solana: Record<string, NameRecord | null> }> {
  const res = await fetchInTime("/api/names", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ solana: wallets }),
  }, NAMES_TIMEOUT_MS);
  if (!res.ok) throw new Error(`names ${res.status}`);
  return res.json();
}

async function flush() {
  timer = null;
  const keys = [...queue];
  queue.clear();
  for (let i = 0; i < keys.length; i += BATCH) void readBatch(keys.slice(i, i + BATCH));
}

async function readBatch(keys: string[]) {
  const { demoMode } = await import("@/lib/chain/fixture");
  if (demoMode()) return settle(keys);
  let chain: Awaited<ReturnType<typeof import("./chain").fetchPlayerChainData>>;
  try {
    const { fetchPlayerChainData } = await import("./chain");
    chain = await fetchPlayerChainData(keys.map((k) => new PublicKey(k)));
  } catch (e) {
    console.warn("[identity] profile read failed", e);
    keys.forEach((k) => asked.delete(k));
    return settle(keys);
  }
  // A Profile with its own picture decides everything; otherwise the names below may still change the label or picture.
  keys.forEach((k, i) => {
    const p = chain[i].profile;
    put(k, { profile: p, attached: chain[i].attached, ...(p && p.avatar.kind !== "name-service" ? { settled: true } : {}) });
  });
  emit();

  const wallets = [...new Set(chain.flatMap((c) => c.wallets))];
  if (wallets.length === 0) return settle(keys);
  try {
    const names = await fetchNames(wallets);
    // The server answers with checksummed addresses; the chain data is lowercase.
    keys.forEach((k, i) => {
      const sol = chain[i].wallets.map((w) => names.solana[w]).find((n) => n) ?? null;
      put(k, { sol, settled: true });
    });
    emit();
  } catch (e) {
    // The Profile is already shown; names simply do not appear this time.
    console.warn("[identity] name lookup failed", e);
    settle(keys);
  }
}

/** How one Player is known right now; empty until the first read lands. */
export function useIdentity(key: string | null | undefined): Identity {
  useEffect(() => {
    if (key) requestIdentity(key);
  }, [key]);
  return useSyncExternalStore(
    subscribe,
    () => (key ? (identities.get(key) ?? EMPTY_IDENTITY) : EMPTY_IDENTITY),
    () => EMPTY_IDENTITY,
  );
}

/** The Players of `keys` whose name or Account key contains `query`; null with nothing typed. Their names are read once a search starts. */
export function useNameSearch(keys: string[], query: string): ReadonlySet<string> | null {
  const q = query.trim().toLowerCase();
  const searching = q !== "";
  useEffect(() => {
    if (searching) keys.forEach(requestIdentity);
  }, [searching, keys]);
  const at = useSyncExternalStore(subscribe, () => version, () => 0);
  return useMemo(
    () => (q === "" ? null : new Set(keys.filter((k) => k.toLowerCase().includes(q) || shownIdentity(k, identities.get(k)).label.toLowerCase().includes(q)))),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `at` stands for the names read so far
    [keys, q, at],
  );
}
