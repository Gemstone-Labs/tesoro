"use client";

import { useEffect } from "react";
import { toast } from "@/components/ui/Toast";
import { useAccount } from "@/lib/account";
import { accountKeyOf } from "@/lib/chain/account-key";
import { prizeNotices, type PrizeJson } from "@/lib/tournament/notices";

const POLL_MS = 60_000;
const storeKey = (account: string) => `tesoro-prizes-seen:${account}`;

/** Mounted once in the app shell: while signed in, a toast for every prize the Player wins (once per prize, per browser). */
export function PrizeNotices() {
  const { auth, snapshot } = useAccount();
  const me = auth.status === "signed-in" ? (snapshot?.accountKey.toBase58() ?? (auth.addresses.solana ? accountKeyOf(auth.addresses.solana) : null)) : null;

  useEffect(() => {
    if (!me) return;
    const ctl = new AbortController();
    const check = async () => {
      try {
        const res = await fetch(`/api/tournament/prizes?account=${me}`, { signal: ctl.signal });
        if (!res.ok) return;
        const { prizes } = (await res.json()) as { prizes: PrizeJson[] };
        const seen = new Set<string>(JSON.parse(localStorage.getItem(storeKey(me)) ?? "[]") as string[]);
        const r = prizeNotices(prizes, seen, Math.floor(Date.now() / 1000));
        localStorage.setItem(storeKey(me), JSON.stringify(r.seen));
        r.lines.forEach(toast);
      } catch {
        // The next poll tries again.
      }
    };
    const first = setTimeout(() => void check(), 3_000);
    const t = setInterval(() => void check(), POLL_MS);
    return () => {
      ctl.abort();
      clearTimeout(first);
      clearInterval(t);
    };
  }, [me]);

  return null;
}
