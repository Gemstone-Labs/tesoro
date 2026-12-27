import type { Connection, PublicKey } from "@solana/web3.js";
import { browserStore } from "../storage";
import { GAME_SERVER_DOWN } from "../errors";
import { CONFIRM_LIMIT_MS, fetchInTime } from "../time-limit";
import { openConnection } from "./connection";

/**
 * The one door to the private rollup. Every Game logs in here, so a page signs in once per wallet per token
 * lifetime (concurrent callers share one login, reloads and tabs reuse the stored token) and never hammers a
 * server that has said "slow down": the rollup bans an IP that keeps logging in, and a retry loop keeps the ban alive.
 */

export type TeeToken = { token: string; expiresAt: number };
type TokenStore = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;
export type TeeAuthDeps = {
  login?: (rpc: string, publicKey: PublicKey, sign: (m: Uint8Array) => Promise<Uint8Array>) => Promise<TeeToken>;
  store?: TokenStore | null;
};

/** The game server cannot be reached for now. Fails at once, with no network call, until `retryAt`. */
export class TeeUnreachableError extends Error {
  override name = "TeeUnreachableError";
  constructor(readonly retryAt: number) {
    super(GAME_SERVER_DOWN);
  }
}

/** A token is reused while it has at least this long left. */
const EXPIRY_MARGIN_MS = 3600_000;
const LOGIN_TRIES = 3;
const RETRY_BASE_MS = 1000;
/** Pause after the server says "client temporarily banned" (-32005): doubles per repeat, capped. */
const BAN_BASE_MS = 60_000;
const BAN_MAX_MS = 300_000;
/** Pause after an HTTP 429 (a short rate limit, not a ban): a few seconds, so a live Match is not frozen. */
const RATE_BASE_MS = 2_000;
const RATE_MAX_MS = 20_000;
/** Pause after a transient failure that survived its retries. */
const FAIL_BASE_MS = 5_000;
const FAIL_MAX_MS = 60_000;
const STORE_PREFIX = "tesoro:tee-token:v1:";
const PAUSE_PREFIX = "tesoro:tee-pause:v1:";

/**
 * The SDK's getAuthToken throws `Failed to authenticate: ${json.error}`, and a ban answers `error` with a JSON-RPC object
 * ({code:-32005,...}), which stringifies to "[object Object]": the code is lost. So we log in ourselves and keep the body.
 * "[object Object]" is still read as a ban, the safe reading of an error whose cause was thrown away.
 */
const BANNED = /-32005|temporarily banned|\[object Object\]/i;
const RATE_LIMITED = /\b429\b|too many requests|rate.?limit/i;
const CANCELLED = /user rejected|rejected the request|user denied|cancelled|canceled/i;

/** A failed login that keeps what the server answered, so a ban is recognised by its code, not by luck. */
export class TeeLoginError extends Error {
  override name = "TeeLoginError";
  constructor(readonly step: "challenge" | "login", readonly status: number, readonly body: string) {
    super(`Failed to ${step === "login" ? "authenticate" : "get challenge"} (HTTP ${status}): ${body.slice(0, 300)}`);
  }
}

/**
 * What a wallet signed for a sign-in nobody answered: the next try sends it again and asks the Player for nothing. It is kept in
 * memory only, until the rollup answers: with a token, or with a refusal (used, or too old), after which a new one is signed. A
 * server error or a rate limit is no answer to it.
 */
const unanswered = new Map<string, { at: number; challenge: string; signature: string }>();
const RESEND_MS = 5 * 60_000;
const noAnswer = (e: unknown): boolean => !(e instanceof TeeLoginError) || e.status >= 500 || e.status === 429;

/** The SDK's login flow (challenge, sign, login) with the server's answer kept in the error. */
export async function teeLogin(rpc: string, publicKey: PublicKey, sign: (m: Uint8Array) => Promise<Uint8Array>): Promise<TeeToken> {
  const bs58 = (await import("bs58")).default;
  const readJson = async (res: Response, step: "challenge" | "login") => {
    // A 200 whose body was lost is no answer: the error passes through as it is.
    const text = await res.text().catch((e: unknown) => (res.ok ? Promise.reject(e) : ""));
    if (res.status !== 200) throw new TeeLoginError(step, res.status, text);
    try {
      return JSON.parse(text) as { challenge?: unknown; token?: unknown; expiresAt?: unknown; error?: unknown };
    } catch {
      throw new TeeLoginError(step, res.status, text);
    }
  };
  const pubkey = publicKey.toString();
  const key = tokenKey(rpc, publicKey);
  let signed = unanswered.get(key);
  if (!signed || Date.now() - signed.at > RESEND_MS) {
    const c = await readJson(await fetchInTime(`${rpc}/auth/challenge?${new URLSearchParams({ pubkey })}`), "challenge");
    if (typeof c.challenge !== "string" || !c.challenge) throw new TeeLoginError("challenge", 200, JSON.stringify(c));
    signed = { at: Date.now(), challenge: c.challenge, signature: bs58.encode(await sign(new TextEncoder().encode(c.challenge))) };
    unanswered.set(key, signed);
  }
  const { challenge, signature } = signed;
  const a = await fetchInTime(
    `${rpc}/auth/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pubkey, challenge, signature }),
    },
    CONFIRM_LIMIT_MS,
  )
    .then((res) => readJson(res, "login"))
    .catch((e: unknown) => {
      if (!noAnswer(e)) unanswered.delete(key);
      throw e;
    });
  unanswered.delete(key);
  if (typeof a.token !== "string" || !a.token) throw new TeeLoginError("login", 200, "No token received");
  return { token: a.token, expiresAt: typeof a.expiresAt === "number" ? a.expiresAt : Date.now() + 30 * 24 * 3600_000 };
}

type Cooldown = { until: number; failures: number };
const cooldowns = new Map<string, Cooldown>();

/**
 * Where a process that is not a page keeps its session between runs (the keeper's one-shot jobs: a file only its user can
 * read). With one installed, the login token and the server's "slow down" pauses outlive the process, so a job started every
 * minute logs in once per token lifetime, and a ban is still waited out by the next run instead of being met with a new login.
 */
let sessionStore: TokenStore | null = null;
export function installTeeSessionStore(store: TokenStore | null): void {
  sessionStore = store;
}
const defaultStore = (): TokenStore | null => sessionStore ?? browserStore();

function storedPause(rpc: string): Cooldown | null {
  try {
    const raw = sessionStore?.getItem(PAUSE_PREFIX + rpc);
    if (!raw) return null;
    const c = JSON.parse(raw) as Cooldown;
    return typeof c.until === "number" && typeof c.failures === "number" ? c : null;
  } catch {
    return null;
  }
}
/** The pause in force for `rpc`: this process's, else the one an earlier run left in the session store. */
function cooldownOf(rpc: string): Cooldown | undefined {
  const mem = cooldowns.get(rpc);
  if (mem) return mem;
  const kept = storedPause(rpc);
  if (kept) cooldowns.set(rpc, kept);
  return kept ?? undefined;
}
function setCooldown(rpc: string, c: Cooldown): void {
  cooldowns.set(rpc, c);
  try {
    sessionStore?.setItem(PAUSE_PREFIX + rpc, JSON.stringify(c));
  } catch {
    /* the pause still holds for this process */
  }
}
function clearCooldown(rpc: string): void {
  if (!cooldownOf(rpc)) return;
  cooldowns.delete(rpc);
  try {
    sessionStore?.removeItem?.(PAUSE_PREFIX + rpc);
  } catch {
    /* nothing kept */
  }
}
const tokens = new Map<string, TeeToken>();
const logins = new Map<string, Promise<TeeToken>>();
const connections = new Map<string, Promise<Connection>>();

const jitter = (ms: number) => ms * (0.8 + 0.2 * Math.random());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tokenKey = (rpc: string, pk: PublicKey) => `${rpc}|${pk.toBase58()}`;

/** Test hook: forget everything held in memory (the stored token survives, as it does across a reload). */
export function resetTeeAuth(): void {
  cooldowns.clear();
  tokens.clear();
  logins.clear();
  connections.clear();
  unanswered.clear();
}

function assertOpen(rpc: string): void {
  const c = cooldownOf(rpc);
  if (c && Date.now() < c.until) throw new TeeUnreachableError(c.until);
}

type PauseKind = "ban" | "rate" | "fail";
function pause(rpc: string, kind: PauseKind): TeeUnreachableError {
  const failures = (cooldownOf(rpc)?.failures ?? 0) + 1;
  const [base, max] = kind === "ban" ? [BAN_BASE_MS, BAN_MAX_MS] : kind === "rate" ? [RATE_BASE_MS, RATE_MAX_MS] : [FAIL_BASE_MS, FAIL_MAX_MS];
  const until = Date.now() + Math.min(max, jitter(base * 2 ** (failures - 1)));
  setCooldown(rpc, { until, failures });
  return new TeeUnreachableError(until);
}

function readStored(store: TokenStore | null, key: string): TeeToken | null {
  try {
    const raw = store?.getItem(STORE_PREFIX + key);
    if (!raw) return null;
    const t = JSON.parse(raw) as TeeToken;
    return typeof t.token === "string" && typeof t.expiresAt === "number" ? t : null;
  } catch {
    return null;
  }
}

const fresh = (t: TeeToken | null | undefined): t is TeeToken => !!t && t.expiresAt - Date.now() > EXPIRY_MARGIN_MS;

/** Drops the token for `pk` (and its connection). With `only`, drops it just when it is still that token, so a late 401 cannot kill a newer login. */
export function invalidateTeeToken(rpc: string, pk: PublicKey, store: TokenStore | null = defaultStore(), only?: string): void {
  const key = tokenKey(rpc, pk);
  if (only !== undefined && tokens.get(key)?.token !== only && readStored(store, key)?.token !== only) return;
  tokens.delete(key);
  connections.delete(key);
  try {
    store?.removeItem?.(STORE_PREFIX + key);
  } catch {
    /* blocked site data */
  }
}

/** Sign-out: forget every login token held in memory or stored, so the next Player on this browser starts clean. */
export function clearTeeTokens(store: (TokenStore & Partial<Pick<Storage, "key" | "length">>) | null = browserStore()): void {
  unanswered.clear();
  tokens.clear();
  connections.clear();
  try {
    if (!store?.removeItem || !store.key || store.length === undefined) return;
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith(STORE_PREFIX)) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
  } catch {
    /* blocked site data */
  }
}

/** A login token for `pk`: from memory, then the stored copy, else one shared login with bounded, backed-off retries. */
export async function teeToken(
  rpc: string,
  pk: PublicKey,
  sign: (m: Uint8Array) => Promise<Uint8Array>,
  deps: TeeAuthDeps = {},
): Promise<TeeToken> {
  const key = tokenKey(rpc, pk);
  const store = deps.store === undefined ? defaultStore() : deps.store;
  const mem = tokens.get(key);
  if (fresh(mem)) return mem;
  const stored = readStored(store, key);
  if (fresh(stored)) {
    tokens.set(key, stored);
    return stored;
  }
  const inflight = logins.get(key);
  if (inflight) return inflight;
  assertOpen(rpc);
  const login = deps.login ?? (teeLogin);
  const run = (async () => {
    for (let i = 0; ; i++) {
      try {
        const t = await login(rpc, pk, sign);
        clearCooldown(rpc);
        tokens.set(key, t);
        try {
          store?.setItem(STORE_PREFIX + key, JSON.stringify(t));
        } catch {
          /* blocked site data */
        }
        return t;
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        if (e instanceof TeeLoginError && e.status === 429) throw pause(rpc, "rate");
        if (CANCELLED.test(text) || (e as { code?: number })?.code === 4001) throw e;
        if (BANNED.test(text)) throw pause(rpc, "ban");
        if (RATE_LIMITED.test(text)) throw pause(rpc, "rate");
        if (i >= LOGIN_TRIES - 1) throw pause(rpc, "fail");
        await sleep(jitter(RETRY_BASE_MS * 2 ** i));
      }
    }
  })();
  logins.set(key, run);
  try {
    return await run;
  } finally {
    logins.delete(key);
  }
}

/**
 * A fetch for rollup calls: while the server has said "banned" or "slow down" it fails at once without touching the network,
 * and a banned or rate-limited answer starts that pause.
 */
export function guardedFetch(rpc: string, inner: typeof fetch = fetchInTime, onUnauthorized?: () => void): typeof fetch {
  return async (input, init) => {
    assertOpen(rpc);
    const res = await inner(input, init);
    if (res.status === 429) throw pause(rpc, "rate");
    if (res.status === 401) onUnauthorized?.();
    const len = Number(res.headers.get("content-length") ?? NaN);
    if (!Number.isFinite(len) || len < 1000) {
      const text = await res.clone().text().catch(() => "");
      if (text.length < 1000 && /-32005|temporarily banned/i.test(text)) pause(rpc, "ban");
      else clearCooldown(rpc);
    } else clearCooldown(rpc);
    return res;
  };
}

/** One authenticated rollup connection per wallet, shared by every caller and every Game in the page. */
export function openTeeConnection(
  rpc: string,
  ws: string,
  pk: PublicKey,
  sign: (m: Uint8Array) => Promise<Uint8Array>,
): Promise<Connection> {
  const key = tokenKey(rpc, pk);
  const cached = connections.get(key);
  if (cached) return cached;
  const p = teeToken(rpc, pk, sign).then(
    ({ token }) =>
      openConnection(`${rpc}?token=${token}`, {
        wsEndpoint: `${ws}?token=${token}`,
        fetch: guardedFetch(rpc, undefined, () => invalidateTeeToken(rpc, pk, undefined, token)),
      }),
  );
  connections.set(key, p);
  p.catch(() => {
    if (connections.get(key) === p) connections.delete(key);
  });
  return p;
}

/** True when this wallet already has a rollup connection, so reading through it asks for no signature. */
export const hasTeeConnection = (rpc: string, pk: PublicKey): boolean => connections.has(tokenKey(rpc, pk));
