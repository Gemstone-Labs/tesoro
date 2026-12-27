import { PublicKey } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TeeLoginError, TeeUnreachableError, teeLogin, clearTeeTokens, guardedFetch, installTeeSessionStore, invalidateTeeToken, resetTeeAuth, teeToken, type TeeAuthDeps } from "./tee-auth";

const RPC = "https://tee.test";
const pk = new PublicKey("11111111111111111111111111111112");
const sign = async (m: Uint8Array) => m;
const ok = (n = 1) => ({ token: `tok${n}`, expiresAt: Date.now() + 24 * 3600_000 });

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}
const deps = (login: TeeAuthDeps["login"], store = memStore()): TeeAuthDeps => ({ login, store });

beforeEach(() => {
  vi.useFakeTimers();
  resetTeeAuth();
});
afterEach(() => vi.useRealTimers());

describe("teeToken", () => {
  it("logs in once for concurrent callers", async () => {
    const login = vi.fn(async () => ok());
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => teeToken(RPC, pk, sign, deps(login))));
    expect(login).toHaveBeenCalledTimes(1);
    expect(new Set(all.map((t) => t.token)).size).toBe(1);
  });

  it("reuses the token until it expires, across a reload", async () => {
    const store = memStore();
    const login = vi.fn(async () => ok());
    await teeToken(RPC, pk, sign, deps(login, store));
    resetTeeAuth(); // a reload keeps only the store
    await teeToken(RPC, pk, sign, deps(login, store));
    expect(login).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    resetTeeAuth();
    await teeToken(RPC, pk, sign, deps(login, store));
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("backs off on a ban instead of hammering", async () => {
    const login = vi.fn(async () => {
      throw new Error('Failed to authenticate: {"code":-32005,"message":"client temporarily banned"}');
    });
    const d = deps(login);
    await expect(teeToken(RPC, pk, sign, d)).rejects.toBeInstanceOf(TeeUnreachableError);
    expect(login).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 50; i++) await expect(teeToken(RPC, pk, sign, d)).rejects.toBeInstanceOf(TeeUnreachableError);
    expect(login).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(61_000);
    await expect(teeToken(RPC, pk, sign, d)).rejects.toBeInstanceOf(TeeUnreachableError);
    expect(login).toHaveBeenCalledTimes(2);
    // the pause grows
    await vi.advanceTimersByTimeAsync(61_000);
    await expect(teeToken(RPC, pk, sign, d)).rejects.toBeInstanceOf(TeeUnreachableError);
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("a rate-limited login pauses for seconds, not a minute", async () => {
    const login = vi.fn(async () => {
      throw new Error("429 too many requests");
    });
    const d = deps(login);
    await expect(teeToken(RPC, pk, sign, d)).rejects.toBeInstanceOf(TeeUnreachableError);
    await vi.advanceTimersByTimeAsync(2_500);
    await expect(teeToken(RPC, pk, sign, d)).rejects.toBeInstanceOf(TeeUnreachableError);
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("retries a transient failure a few times with growing waits, then stops", async () => {
    const login = vi.fn(async () => {
      throw new Error("fetch failed");
    });
    const p = teeToken(RPC, pk, sign, deps(login)).catch((e) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await p).toBeInstanceOf(TeeUnreachableError);
    expect(login).toHaveBeenCalledTimes(3);
  });

  it("recovers after a transient failure", async () => {
    const login = vi.fn().mockRejectedValueOnce(new Error("fetch failed")).mockResolvedValue(ok());
    const p = teeToken(RPC, pk, sign, deps(login));
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await p).token).toBe("tok1");
  });

  it("does not retry when the Player cancels the signature", async () => {
    const login = vi.fn(async () => {
      throw Object.assign(new Error("User rejected the request"), { code: 4001 });
    });
    await expect(teeToken(RPC, pk, sign, deps(login))).rejects.toThrow(/rejected/);
    expect(login).toHaveBeenCalledTimes(1);
    await expect(teeToken(RPC, pk, sign, deps(login))).rejects.toThrow(/rejected/);
    expect(login).toHaveBeenCalledTimes(2);
  });
});

describe("guardedFetch", () => {
  it("pauses every rollup call after a banned answer, without touching the network", async () => {
    const inner = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32005, message: "client temporarily banned" }, id: 1 }), { status: 200 }));
    const f = guardedFetch(RPC, inner as unknown as typeof fetch);
    await f(RPC, {});
    await expect(f(RPC, {})).rejects.toBeInstanceOf(TeeUnreachableError);
    await expect(f(RPC, {})).rejects.toBeInstanceOf(TeeUnreachableError);
    expect(inner).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(61_000);
    await f(RPC, {});
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it("treats HTTP 429 as a short rate limit, not a ban", async () => {
    const inner = vi.fn().mockResolvedValueOnce(new Response("slow down", { status: 429 })).mockResolvedValue(new Response("{}", { status: 200 }));
    const f = guardedFetch(RPC, inner as unknown as typeof fetch);
    await expect(f(RPC, {})).rejects.toBeInstanceOf(TeeUnreachableError);
    await expect(f(RPC, {})).rejects.toBeInstanceOf(TeeUnreachableError);
    expect(inner).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_500);
    expect((await f(RPC, {})).status).toBe(200);
  });

  it("a 401 drops the token once; the next caller logs in fresh, and a late 401 from the old token does not drop the new one", async () => {
    const store = memStore();
    let n = 0;
    const login = vi.fn(async () => ok(++n));
    const d = deps(login, store);
    const old = await teeToken(RPC, pk, sign, d);
    invalidateTeeToken(RPC, pk, store, old.token);
    const fresh = await teeToken(RPC, pk, sign, d);
    expect(fresh.token).toBe("tok2");
    expect(login).toHaveBeenCalledTimes(2);
    invalidateTeeToken(RPC, pk, store, old.token); // late 401 from the old connection
    expect((await teeToken(RPC, pk, sign, d)).token).toBe("tok2");
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("sign-out clears every stored token and nothing else", async () => {
    const m = new Map<string, string>([["other", "x"]]);
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } };
    const login = vi.fn(async () => ok());
    await teeToken(RPC, pk, sign, deps(login, store));
    clearTeeTokens(store);
    expect([...m.keys()]).toEqual(["other"]);
    await teeToken(RPC, pk, sign, deps(login, store));
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("keeps one token per wallet", async () => {
    const other = new PublicKey("11111111111111111111111111111113");
    const store = memStore();
    let n = 0;
    const login = vi.fn(async () => ok(++n));
    const a = await teeToken(RPC, pk, sign, deps(login, store));
    const b = await teeToken(RPC, other, sign, deps(login, store));
    expect(a.token).not.toBe(b.token);
    resetTeeAuth();
    expect((await teeToken(RPC, pk, sign, deps(login, store))).token).toBe(a.token);
    expect((await teeToken(RPC, other, sign, deps(login, store))).token).toBe(b.token);
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("login and rollup share one pause", async () => {
    const login = vi.fn(async () => {
      throw new Error("Failed to authenticate: client temporarily banned -32005");
    });
    await expect(teeToken(RPC, pk, sign, deps(login))).rejects.toBeInstanceOf(TeeUnreachableError);
    const inner = vi.fn(async () => new Response("{}"));
    await expect(guardedFetch(RPC, inner as unknown as typeof fetch)(RPC, {})).rejects.toBeInstanceOf(TeeUnreachableError);
    expect(inner).not.toHaveBeenCalled();
  });
});

describe("ban detection with the real error shapes", () => {
  it("the SDK's stringified object error counts as a ban (no retry loop)", async () => {
    const login = vi.fn(async () => {
      throw new Error(`Failed to authenticate: ${{ code: -32005, message: "client temporarily banned" }}`); // "[object Object]"
    });
    await expect(teeToken(RPC, pk, sign, deps(login))).rejects.toBeInstanceOf(TeeUnreachableError);
    expect(login).toHaveBeenCalledTimes(1);
  });

  it("teeLogin keeps the server's JSON-RPC ban answer and takes the long pause", async () => {
    const f = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/auth/challenge")) return new Response(JSON.stringify({ challenge: "hello" }), { status: 200 });
      return new Response(JSON.stringify({ error: { code: -32005, message: "client temporarily banned" } }), { status: 403 });
    });
    vi.stubGlobal("fetch", f);
    try {
      await expect(teeLogin(RPC, pk, sign)).rejects.toMatchObject({ name: "TeeLoginError", status: 403, body: expect.stringContaining("-32005") });
      f.mockClear();
      const d: TeeAuthDeps = { store: memStore() };
      const t0 = Date.now();
      const err = await teeToken(RPC, pk, sign, d).catch((e) => e);
      expect(err).toBeInstanceOf(TeeUnreachableError);
      expect(err.retryAt - t0).toBeGreaterThanOrEqual(48_000);
      expect(f).toHaveBeenCalledTimes(2); // one challenge + one login, no retry
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a ban on the challenge step is a ban too", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: -32005, message: "client temporarily banned" } }), { status: 403 })));
    try {
      const err = await teeToken(RPC, pk, sign, { store: memStore() }).catch((e) => e);
      expect(err).toBeInstanceOf(TeeUnreachableError);
      expect(err.retryAt - Date.now()).toBeGreaterThan(40_000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("any other failure backs off: 3 tries, then a pause with no network", async () => {
    const login = vi.fn(async () => {
      throw new TeeLoginError("login", 500, "boom");
    });
    const d = deps(login);
    const p = teeToken(RPC, pk, sign, d).catch((e) => e);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(await p).toBeInstanceOf(TeeUnreachableError);
    expect(login).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 20; i++) await teeToken(RPC, pk, sign, d).catch(() => {});
    expect(login).toHaveBeenCalledTimes(3);
  });
});

describe("a session store installed by a process that is not a page (the keeper's one-shot jobs)", () => {
  afterEach(() => installTeeSessionStore(null));

  it("the next run reuses the login until shortly before it expires", async () => {
    installTeeSessionStore(memStore());
    const login = vi.fn(async () => ({ token: "tok", expiresAt: Date.now() + 30 * 24 * 3600_000 }));
    // a run a minute for a day: one login
    for (let run = 0; run < 1440; run++) {
      resetTeeAuth();
      await teeToken(RPC, pk, sign, { login });
      vi.setSystemTime(Date.now() + 60_000);
    }
    expect(login).toHaveBeenCalledTimes(1);
    // an hour before it expires the next run logs in again
    vi.setSystemTime(Date.now() + 29 * 24 * 3600_000 - 3600_000);
    resetTeeAuth();
    await teeToken(RPC, pk, sign, { login });
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("a refused token is dropped from the store, and only then does the next run log in", async () => {
    const store = memStore();
    installTeeSessionStore(store);
    const login = vi.fn().mockResolvedValueOnce(ok(1)).mockResolvedValueOnce(ok(2));
    await teeToken(RPC, pk, sign, { login });
    const f = guardedFetch(RPC, async () => new Response("", { status: 401 }), () => invalidateTeeToken(RPC, pk, undefined, "tok1"));
    await f("https://tee.test");
    resetTeeAuth();
    expect((await teeToken(RPC, pk, sign, { login })).token).toBe("tok2");
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("a ban is waited out by the next run too, and a repeat doubles the wait", async () => {
    installTeeSessionStore(memStore());
    const login = vi.fn(async () => {
      throw new TeeLoginError("login", 200, '{"error":{"code":-32005,"message":"client temporarily banned"}}');
    });
    await expect(teeToken(RPC, pk, sign, { login })).rejects.toBeInstanceOf(TeeUnreachableError);
    // the runs of the next 45 seconds: no login
    for (const later of [15_000, 30_000, 45_000]) {
      vi.setSystemTime(Date.now() + 15_000);
      resetTeeAuth();
      await expect(teeToken(RPC, pk, sign, { login }), `${later}`).rejects.toBeInstanceOf(TeeUnreachableError);
    }
    expect(login).toHaveBeenCalledTimes(1);
    // after the first pause (at most 60 s) one login is tried; banned again, the pause is now up to 120 s
    vi.setSystemTime(Date.now() + 16_000);
    resetTeeAuth();
    const again = await teeToken(RPC, pk, sign, { login }).then(
      () => null,
      (e) => e as TeeUnreachableError,
    );
    expect(login).toHaveBeenCalledTimes(2);
    expect(again!.retryAt - Date.now()).toBeGreaterThan(90_000);
  });

  it("a good answer ends the stored pause", async () => {
    const store = memStore();
    installTeeSessionStore(store);
    const banned = vi.fn(async () => {
      throw new TeeLoginError("login", 200, '{"error":{"code":-32005}}');
    });
    await expect(teeToken(RPC, pk, sign, { login: banned })).rejects.toBeInstanceOf(TeeUnreachableError);
    vi.setSystemTime(Date.now() + 61_000);
    resetTeeAuth();
    await teeToken(RPC, pk, sign, { login: async () => ok() });
    resetTeeAuth();
    const first = await teeToken(RPC, pk, sign, { login: banned }).catch((e) => e);
    expect(first.token, "the stored token is still used").toBe("tok1");
  });
});

describe("a sign-in the rollup is slow to answer", () => {
  const seconds = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
  /** The rollup's sign-in: `login` answers each sign-in in turn; a request nobody answers ends when its time limit does. */
  function rollup(...login: (() => Promise<Response>)[]) {
    let challenges = 0;
    const logins: string[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
      if (url.includes("/auth/challenge")) return Promise.resolve(Response.json({ challenge: `c${++challenges}` }));
      logins.push(String(init.body));
      const gaveUp = new Promise<never>((_, no) => init.signal?.addEventListener("abort", () => no(init.signal!.reason)));
      return Promise.race([login[logins.length - 1](), gaveUp]);
    });
    return logins;
  }
  const never = () => new Promise<never>(() => {});
  const yes = async () => Response.json({ token: "tok", expiresAt: Date.now() + 24 * 3600_000 });
  const signer = () => vi.fn(sign);
  /** The Player's page opens the rollup; `ms` later. */
  const after = async (ms: number, s: ReturnType<typeof signer>) => {
    const p = teeToken(RPC, pk, s, { store: memStore() }).then((t) => t.token, (e: Error) => e.name);
    await vi.advanceTimersByTimeAsync(ms);
    return p;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("30 s to the first answer: the Player signs once and gets in", async () => {
    const logins = rollup(() => seconds(30).then(yes), yes);
    const s = signer();
    expect(await after(31_000, s)).toBe("tok");
    expect(s).toHaveBeenCalledTimes(1);
    expect(logins).toHaveLength(1);
  });

  it("no answer at all: the signature the Player gave is sent again, not asked for again", async () => {
    const logins = rollup(never, yes);
    const s = signer();
    expect(await after(50_000, s)).toBe("tok");
    expect(s).toHaveBeenCalledTimes(1);
    expect(logins).toHaveLength(2);
    expect(logins[1]).toBe(logins[0]);
  });

  it("three times no answer, and the page asks again after the pause: still the same signature", async () => {
    const logins = rollup(never, never, never, yes);
    const s = signer();
    expect(await after(140_000, s)).toBe("TeeUnreachableError");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await after(0, s)).toBe("tok");
    expect(s).toHaveBeenCalledTimes(1);
    expect(new Set(logins).size).toBe(1);
  });

  it("the rollup refuses the signature it is sent again: only then the Player signs a new one", async () => {
    const logins = rollup(never, async () => new Response("challenge expired", { status: 401 }), yes);
    const s = signer();
    expect(await after(60_000, s)).toBe("tok");
    expect(s).toHaveBeenCalledTimes(2);
    expect(logins[2]).toContain("c2");
  });

  it.each([
    ["a gateway that gave up waiting (504)", async () => new Response("", { status: 504 })],
    ["an answer whose body was lost", async () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError("terminated")) }))],
  ])("%s is no answer either: the same signature is sent again", async (_, lost) => {
    const logins = rollup(lost, yes);
    const s = signer();
    expect(await after(5_000, s)).toBe("tok");
    expect(s).toHaveBeenCalledTimes(1);
    expect(logins[1]).toBe(logins[0]);
  });

  it("a rate limit is no answer either, and a signature is not sent again for ever: after 5 minutes a new one is signed", async () => {
    const logins = rollup(async () => new Response("", { status: 429 }), async () => new Response("", { status: 429 }), yes);
    const s = signer();
    expect(await after(3_000, s)).toBe("TeeUnreachableError");
    expect(await after(0, s)).toBe("TeeUnreachableError");
    expect(logins[1]).toBe(logins[0]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(await after(0, s)).toBe("tok");
    expect(s).toHaveBeenCalledTimes(2);
  });

  it("signing out forgets a signature that was still waiting", async () => {
    rollup(never, never, never, yes);
    const s = signer();
    await after(140_000, s);
    clearTeeTokens(null);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await after(0, s)).toBe("tok");
    expect(s).toHaveBeenCalledTimes(2);
  });
});
