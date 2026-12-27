/**
 * Primary .sol (Bonfida SNS) names for wallet addresses,
 * read from the mainnet registries. Read-only; answers are cached in memory so a page of Players costs a few lookups once.
 * Failures are never errors to the caller: a name that cannot be read is simply absent.
 */
import { PublicKey } from "@solana/web3.js";
import { openConnection } from "@/lib/chain/connection";

export interface NameRecord {
  /** Full name with its suffix, e.g. `ana.sol`. */
  name: string;
  /** An https image URL from the name's record, when it has one. */
  avatar: string | null;
}

export interface NameRequest {
  solana: string[];
}

export interface NameResult {
  solana: Record<string, NameRecord | null>;
}

/** What a registry answers; the real ones are below, tests pass their own. */
export interface NameSources {
  /** Primary .sol name (without suffix) per wallet, undefined when none or stale. */
  solPrimary(wallets: PublicKey[]): Promise<(string | undefined)[]>;
}

export const MAX_ADDRESSES = 50;
const TTL_FOUND_MS = 10 * 60_000;
const TTL_NONE_MS = 3 * 60_000;
const TTL_FAILED_MS = 30_000;
const MAX_ENTRIES = 5000;
const NAME_PART = /^[\p{L}\p{N}._-]{1,63}$/u;

type Entry = { at: number; ttl: number; value: NameRecord | null };

export class NameCache {
  private readonly map = new Map<string, Entry>();

  get(key: string, now = Date.now()): { value: NameRecord | null } | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (now - e.at >= e.ttl) {
      this.map.delete(key);
      return undefined;
    }
    return { value: e.value };
  }

  set(key: string, value: NameRecord | null, ttl: number, now = Date.now()) {
    if (this.map.size >= MAX_ENTRIES) this.map.delete(this.map.keys().next().value as string);
    this.map.set(key, { at: now, ttl, value });
  }
}

/** Only https image URLs reach the browser; anything else (data:, javascript:, http:) is dropped. */
export function safeImageUrl(url: unknown): string | null {
  if (typeof url !== "string" || url.length === 0 || url.length > 512) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("name lookup timed out")), ms);
    p.then(resolve, reject).finally(() => clearTimeout(t));
  });
}

export function parseRequest(raw: unknown): NameRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const { solana = [] } = raw as Record<string, unknown>;
  if (!Array.isArray(solana) || solana.length > MAX_ADDRESSES) return null;
  const sol: string[] = [];
  for (const s of solana) {
    if (typeof s !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return null;
    sol.push(s);
  }
  return { solana: [...new Set(sol)] };
}

export async function resolveNames(req: NameRequest, sources: NameSources, cache: NameCache, now = Date.now()): Promise<NameResult> {
  const out: NameResult = { solana: {} };

  const missSol: PublicKey[] = [];
  for (const a of req.solana) {
    const hit = cache.get(`sol:${a}`, now);
    if (hit) out.solana[a] = hit.value;
    else missSol.push(new PublicKey(a));
  }
  await (async () => {
    if (missSol.length === 0) return;
    let names: (string | undefined)[] | null = null;
    try {
      names = await sources.solPrimary(missSol);
    } catch {
      names = null;
    }
    await Promise.all(
      missSol.map(async (w, i) => {
        const a = w.toBase58();
        if (!names) {
          out.solana[a] = null;
          cache.set(`sol:${a}`, null, TTL_FAILED_MS, now);
          return;
        }
        const part = names[i];
        if (!part || !NAME_PART.test(part)) {
          out.solana[a] = null;
          cache.set(`sol:${a}`, null, TTL_NONE_MS, now);
          return;
        }
        // SDK 4.x cannot read pictures of .sol names (it resolves records under .sns only), so a .sol name carries none.
        const value = { name: `${part}.sol`, avatar: null };
        out.solana[a] = value;
        cache.set(`sol:${a}`, value, TTL_FOUND_MS, now);
      }),
    );
  })();

  return out;
}

const SOL_RPC = process.env.TESORO_SOL_MAINNET_RPC || "https://api.mainnet-beta.solana.com";
const LOOKUP_MS = 4000;
let real: NameSources | null = null;

/** The mainnet registries: SNS primary domains. */
export function mainnetSources(): NameSources {
  if (real) return real;
  const sol = openConnection(SOL_RPC);
  real = {
    async solPrimary(wallets) {
      const { getMultiplePrimaryDomains } = await import("@bonfida/spl-name-service");
      return withTimeout(getMultiplePrimaryDomains(sol, wallets), LOOKUP_MS * 2);
    },
  };
  return real;
}
