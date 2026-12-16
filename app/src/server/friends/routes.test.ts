import { Keypair } from "@solana/web3.js";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import { accountKeyOf } from "../../lib/chain/account-key";
import { newNonce, signedMessage } from "../../lib/chain/signed-request";
import { DemoHttpError, type AuthEnv } from "../request-auth";
import { MAX_FRIENDS, MAX_OUTGOING, pairOf } from "./rules";
import { handleFriends, requestIsHttps, startSession, type FriendsDeps, type OpenChallenge } from "./routes";
import { MemoryFriendsStore } from "./store";
import { FREE_LATE_MS } from "./free";
import { FREE_RUN_MS } from "@/lib/friends/free";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const dev: AuthEnv = { production: false, devWallet: true, verifyToken: async () => null };
const ORIGIN = { origin: "https://www.playtesoro.com", host: "www.playtesoro.com" };

function signed(kp: Keypair, at = NOW) {
  const address = kp.publicKey.toBase58();
  const nonce = newNonce();
  const sig = nacl.sign.detached(new TextEncoder().encode(signedMessage("tesoro-friends", "session", address, at, nonce, {})), kp.secretKey);
  return { step: "session", address, ts: at, nonce, signature: Buffer.from(sig).toString("base64") };
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof DemoHttpError ? e.code : String(e);
  }
};

function world(opts: { env?: AuthEnv } = {}) {
  const store = new MemoryFriendsStore();
  const open = new Map<string, OpenChallenge>();
  let now = NOW;
  let tokens = 0;
  const deps: FriendsDeps = {
    store,
    now: () => now,
    env: opts.env ?? dev,
    openChallenge: async (id) => open.get(id) ?? null,
    newToken: () => `token-${++tokens}`,
  };
  const player = async (authorization: string | null = null) => {
    const kp = Keypair.generate();
    const s = await startSession(deps, signed(kp, now), authorization);
    const call = (body: Record<string, unknown>, ctx: Partial<{ token: string | null; authorization: string | null; origin: string | null }> = {}) =>
      handleFriends(deps, body, { token: s.token, authorization, ...ORIGIN, ...ctx }).then((r) => r.result as Record<string, any>);
    return { kp, account: s.account, token: s.token, call };
  };
    /** Moves the clock; sessions stay valid unless `expireSessions`. */
  const advance = (ms: number, expireSessions = false) => {
    now += ms;
    if (!expireSessions) for (const x of store.sessions.values()) x.expiresAt += ms;
  };
  return { store, open, deps, player, advance };
}

/** A Match key: the opener's Account and its counter value. */
const mk = (n: number) => `${"1".repeat(32)}-${n}`;

describe("Friends session", () => {
  it("starts from one signature and names the Account, not the wallet", async () => {
    const w = world();
    const a = await w.player();
    expect(a.account).toBe(accountKeyOf(a.kp.publicKey.toBase58()));
    expect((await a.call({ op: "list" })).friends).toEqual([]);
  });

  it("refuses a forged, missing or expired session cookie", async () => {
    const w = world();
    const a = await w.player();
    expect(await code(a.call({ op: "list" }, { token: "token-999" }))).toBe("no-session");
    expect(await code(a.call({ op: "list" }, { token: null }))).toBe("no-session");
    w.advance(31 * DAY, true);
    expect(await code(a.call({ op: "list" }))).toBe("no-session");
  });

  it("refuses a request from another site or with no Origin", async () => {
    const w = world();
    const a = await w.player();
    expect(await code(a.call({ op: "list" }, { origin: "https://evil.example" }))).toBe("bad-origin");
    expect(await code(a.call({ op: "list" }, { origin: null }))).toBe("bad-origin");
  });

  it("refuses a replayed session signature, even on a server that never saw it", async () => {
    const w = world();
    const kp = Keypair.generate();
    const body = signed(kp);
    await startSession(w.deps, body, null);
    expect(await code(startSession(w.deps, body, null))).toBe("replayed");
    // Another instance: its own in-memory nonces are empty, the stored nonce still refuses it.
    expect(await w.store.createSession("x", { account: "a", authority: "a", privySub: null, expiresAt: NOW + DAY }, body.nonce)).toBe(false);
  });

  it("refuses a wrong-wallet signature", async () => {
    const w = world();
    const body = { ...signed(Keypair.generate()), address: Keypair.generate().publicKey.toBase58() };
    expect(await code(startSession(w.deps, body, null))).toBe("bad-signature");
  });

  it("ends when the Privy sign-in is gone or belongs to someone else", async () => {
    const subs: Record<string, string> = { "tok-a": "did:privy:a", "tok-b": "did:privy:b" };
    const env: AuthEnv = { production: true, devWallet: false, privyAppId: "app", verifyToken: async (t) => subs[t] ?? null };
    const w = world({ env });
    const a = await w.player("Bearer tok-a");
    expect((await a.call({ op: "list" })).friends).toEqual([]);
    expect(await code(a.call({ op: "list" }, { authorization: "Bearer tok-b" }))).toBe("no-session");
    expect(await code(a.call({ op: "list" }, { authorization: null }))).toBe("no-session");
  });

  it("signs out", async () => {
    const w = world();
    const a = await w.player();
    await a.call({ op: "sign-out" });
    expect(await code(a.call({ op: "list" }))).toBe("no-session");
  });
});

describe("Friend requests", () => {
  it("become a friendship when accepted; the sender sees the new Friend until they look", async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    expect(await a.call({ op: "request", to: b.account })).toEqual({ status: "sent" });
    const bv = await b.call({ op: "list" });
    expect(bv.incoming.map((r: any) => r.account)).toEqual([a.account]);
    expect(bv.badge).toBe(1);
    expect((await a.call({ op: "list" })).outgoing.map((r: any) => r.account)).toEqual([b.account]);

    expect(await b.call({ op: "accept", from: a.account })).toEqual({ status: "friends" });
    const av = await a.call({ op: "list" });
    expect(av.friends).toEqual([{ account: b.account, since: NOW, isNew: true }]);
    expect(av.badge).toBe(1);
    expect((await b.call({ op: "list" })).friends[0].isNew).toBe(false);
    await a.call({ op: "seen" });
    expect((await a.call({ op: "list" })).badge).toBe(0);
  });

  it("takes a wallet address for the other Player and maps it to their Account", async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    await a.call({ op: "request", to: b.kp.publicKey.toBase58() });
    expect((await b.call({ op: "list" })).incoming[0].account).toBe(a.account);
  });

  it("refuses yourself and repeats", async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    expect(await a.call({ op: "request", to: a.account })).toEqual({ status: "self" });
    await a.call({ op: "request", to: b.account });
    expect(await a.call({ op: "request", to: b.account })).toEqual({ status: "sent" });
    await b.call({ op: "accept", from: a.account });
    expect(await a.call({ op: "request", to: b.account })).toEqual({ status: "already-friends" });
  });

  it("crossing requests make Friends at once", async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    await a.call({ op: "request", to: b.account });
    expect(await b.call({ op: "request", to: a.account })).toEqual({ status: "friends" });
    expect((await a.call({ op: "list" })).friends.map((f: any) => f.account)).toEqual([b.account]);
    expect((await a.call({ op: "list" })).incoming).toEqual([]);
  });

  it("a decline is silent: the sender still sees Request sent, can't re-send for 30 days, then can", async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    await a.call({ op: "request", to: b.account });
    await b.call({ op: "decline", from: a.account });
    expect((await b.call({ op: "list" })).incoming).toEqual([]);
    expect((await a.call({ op: "list" })).outgoing.map((r: any) => r.account)).toEqual([b.account]);
    expect(await a.call({ op: "request", to: b.account })).toEqual({ status: "sent" });
    // A declined request is not one B can accept, and it doesn't turn B's own request into a friendship.
    expect(await b.call({ op: "accept", from: a.account })).toEqual({ status: "gone" });
    w.advance(31 * DAY);
    expect((await a.call({ op: "list" })).outgoing).toEqual([]);
    expect(await a.call({ op: "request", to: b.account })).toEqual({ status: "sent" });
  });

  it("a request nobody answers is gone after 30 days", async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    await a.call({ op: "request", to: b.account });
    w.advance(31 * DAY);
    expect((await b.call({ op: "list" })).incoming).toEqual([]);
    expect(await b.call({ op: "accept", from: a.account })).toEqual({ status: "gone" });
  });

  it("Remove is silent, for both, and clears an old decline", async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    await a.call({ op: "request", to: b.account });
    await b.call({ op: "accept", from: a.account });
    await b.call({ op: "remove", account: a.account });
    expect((await a.call({ op: "list" })).friends).toEqual([]);
    expect((await b.call({ op: "list" })).friends).toEqual([]);
    expect(await a.call({ op: "request", to: b.account })).toEqual({ status: "sent" });
    await b.call({ op: "decline", from: a.account });
    await a.call({ op: "remove", account: b.account });
    expect(await a.call({ op: "request", to: b.account })).toEqual({ status: "sent" });
    expect((await b.call({ op: "list" })).incoming.map((r: any) => r.account)).toEqual([a.account]);
  });

  it("caps Friends at 500 and waiting requests at 50", async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    for (let i = 0; i < MAX_OUTGOING; i++) await w.store.request(a.account, `X${i}`, NOW);
    expect(await a.call({ op: "request", to: b.account })).toEqual({ status: "request-cap" });
    await w.store.remove(a.account, "X0");
    expect(await a.call({ op: "request", to: b.account })).toEqual({ status: "sent" });

    for (let i = 0; i < MAX_FRIENDS; i++) {
      const [x, y] = pairOf(b.account, `F${i}`);
      w.store.friendships.set(`${x}|${y}`, { a: x, b: y, since: NOW, aSeen: true, bSeen: true });
    }
    expect(await b.call({ op: "accept", from: a.account })).toEqual({ status: "friend-cap" });
    expect(await a.call({ op: "list" }).then((v) => v.friends)).toEqual([]);
  });
});

describe("Friend links", () => {
  it("one tap makes Friends; the owner sees the new Friend; reset ends the old link", async () => {
    const w = world();
    const [a, b, c] = [await w.player(), await w.player(), await w.player()];
    const { code: link } = await a.call({ op: "link" });
    expect((await a.call({ op: "link" })).code).toBe(link);
    expect(await a.call({ op: "redeem", code: link })).toEqual({ status: "own", owner: a.account });
    expect(await b.call({ op: "redeem", code: link })).toEqual({ status: "friends", owner: a.account });
    expect(await b.call({ op: "redeem", code: link })).toEqual({ status: "already-friends", owner: a.account });
    expect((await a.call({ op: "list" })).friends).toEqual([{ account: b.account, since: NOW, isNew: true }]);
    const { code: fresh } = await a.call({ op: "reset-link" });
    expect(fresh).not.toBe(link);
    expect(await c.call({ op: "redeem", code: link })).toEqual({ status: "gone" });
    expect(await c.call({ op: "redeem", code: "not a code" })).toEqual({ status: "gone" });
  });

  it("limits how many links one Account opens in a day", async () => {
    const w = world();
    const a = await w.player();
    for (let i = 0; i < 20; i++) await a.call({ op: "redeem", code: "1111111111" });
    expect(await code(a.call({ op: "redeem", code: "1111111111" }))).toBe("too-many");
  });
});

describe("friend Challenges", () => {
  const friends = async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    await a.call({ op: "request", to: b.account });
    await b.call({ op: "accept", from: a.account });
    return { w, a, b };
  };

  it("records only an open Challenge the sender opened, for a Friend, and shows it while it is open", async () => {
    const { w, a, b } = await friends();
    w.open.set(mk(11), { game: "holdem", entry: 500, opener: b.account });
    expect(await code(a.call({ op: "challenge", matchId: mk(11), to: b.account }))).toBe("not-your-challenge");
    expect(await code(a.call({ op: "challenge", matchId: mk(13), to: b.account }))).toBe("not-your-challenge");
    w.open.set(mk(13), { game: "holdem", entry: 500, opener: a.account });
    const stranger = await w.player();
    expect(await a.call({ op: "challenge", matchId: mk(13), to: stranger.account })).toEqual({ status: "not-friends" });
    expect(await a.call({ op: "challenge", matchId: mk(13), to: b.account })).toEqual({ status: "recorded" });
    expect(await a.call({ op: "challenge", matchId: mk(13), to: b.account })).toEqual({ status: "duplicate" });
    const bv = await b.call({ op: "list" });
    expect(bv.challenges).toEqual([{ matchId: mk(13), from: a.account, at: NOW, game: "holdem", entry: 500 }]);
    expect(bv.badge).toBe(1);
    w.open.delete(mk(13)); // joined, or refunded
    expect((await b.call({ op: "list" })).challenges).toEqual([]);
  });

  it("caps a sender at 10 Challenges a day", async () => {
    const { w, a, b } = await friends();
    const c = await w.player();
    await a.call({ op: "request", to: c.account });
    await c.call({ op: "accept", from: a.account });
    for (let i = 0; i < 10; i++) {
      const id = mk(101 + 2 * i);
      w.open.set(id, { game: "block-puzzle", entry: 500, opener: a.account });
      expect(await a.call({ op: "challenge", matchId: id, to: i < 5 ? b.account : c.account })).toEqual({ status: "recorded" });
    }
    w.open.set(mk(999), { game: "block-puzzle", entry: 500, opener: a.account });
    expect(await a.call({ op: "challenge", matchId: mk(999), to: b.account })).toEqual({ status: "challenge-cap" });
  });

  it("checks the shared cap before a paid Challenge for a Friend opens, so no Gemas go on one the Friend never sees", async () => {
    const { w, a, b } = await friends();
    expect(await a.call({ op: "challenge-check" })).toEqual({ status: "room" });
    for (let i = 0; i < 6; i++) {
      w.open.set(mk(201 + i), { game: "block-puzzle", entry: 500, opener: a.account });
      await a.call({ op: "challenge", matchId: mk(201 + i), to: b.account });
    }
    for (let i = 0; i < 4; i++) await a.call({ op: "free-open", id: crypto.randomUUID(), to: b.account });
    const refused = await a.call({ op: "challenge-check" }).catch((e: DemoHttpError) => [e.code, e.message]);
    expect(refused).toEqual(["challenge-cap", "You can send 10 Challenges a day, free and paid together. Try again tomorrow."]);
    w.advance(DAY);
    expect(await a.call({ op: "challenge-check" })).toEqual({ status: "room" });
  });

  it("drops Challenges from someone who is no longer a Friend", async () => {
    const { w, a, b } = await friends();
    w.open.set(mk(15), { game: "holdem", entry: 500, opener: a.account });
    await a.call({ op: "challenge", matchId: mk(15), to: b.account });
    await b.call({ op: "remove", account: a.account });
    expect((await b.call({ op: "list" })).challenges).toEqual([]);
  });
});

describe("request checks", () => {
  it("refuses a Match id that is not a u64", async () => {
    const w = world();
    const a = await w.player();
    expect(await code(a.call({ op: "challenge", matchId: "99999999999999999999", to: a.account }))).toBe("bad-request");
    expect(await code(a.call({ op: "challenge", matchId: "12a", to: a.account }))).toBe("bad-request");
  });

  it("reads every listed Challenge in one batch when it can", async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    await a.call({ op: "request", to: b.account });
    await b.call({ op: "accept", from: a.account });
    w.open.set(mk(21), { game: "holdem", entry: 500, opener: a.account });
    w.open.set(mk(23), { game: "holdem", entry: 500, opener: a.account });
    await a.call({ op: "challenge", matchId: mk(21), to: b.account });
    await a.call({ op: "challenge", matchId: mk(23), to: b.account });
    const batches: string[][] = [];
    w.deps.openChallenges = async (ids) => (batches.push(ids), ids.map((id) => w.open.get(id) ?? null));
    expect((await b.call({ op: "list" })).challenges.map((c: { matchId: string }) => c.matchId).sort()).toEqual([mk(21), mk(23)]);
    expect(batches).toHaveLength(1);
  });

  it("knows HTTPS from the proxy header or the URL", () => {
    expect(requestIsHttps(new Request("http://x/api", { headers: { "x-forwarded-proto": "https" } }))).toBe(true);
    expect(requestIsHttps(new Request("https://x/api"))).toBe(true);
    expect(requestIsHttps(new Request("http://localhost:3381/api"))).toBe(false);
  });
});

describe("Free Challenge", () => {
  const pair = async () => {
    const w = world();
    const [a, b] = [await w.player(), await w.player()];
    await a.call({ op: "request", to: b.account });
    await b.call({ op: "accept", from: a.account });
    return { w, a, b };
  };

  it("keeps a result on the list for a day after it lands, even one accepted and played at the last moment", async () => {
    const { w, a, b } = await pair();
    const id = crypto.randomUUID();
    await a.call({ op: "free-open", id, to: b.account });
    w.advance(DAY - 1_000);
    await b.call({ op: "free-accept", id });
    w.advance(DAY - 1_000);
    await a.call({ op: "free-start", id });
    await a.call({ op: "free-play", id, moves: [{ piece: 0, x: 0, y: 0 }] });
    w.advance(FREE_RUN_MS + FREE_LATE_MS);
    expect((await a.call({ op: "list" })).free).toMatchObject([{ id, phase: "not-played" }]);
    w.advance(DAY - 60_000);
    for (const p of [a, b]) expect((await p.call({ op: "list" })).free).toMatchObject([{ id, phase: "not-played" }]);
  });

  it("leaves out a stored Challenge whose moves no longer replay, and still lists the rest for both Players", async () => {
    const { w, a, b } = await pair();
    const [good, broken] = [crypto.randomUUID(), crypto.randomUUID()];
    await a.call({ op: "free-open", id: good, to: b.account });
    await a.call({ op: "free-open", id: broken, to: b.account });
    w.store.free.get(broken)!.logs[0] = [{ piece: 0, x: 99, y: 99 }];
    for (const p of [a, b]) expect((await p.call({ op: "list" })).free).toMatchObject([{ id: good }]);
  });

  it("shares one 10-a-day count with paid Challenges; retries are not counted", async () => {
    const { w, a, b } = await pair();
    const refused = (p: Promise<unknown>) => p.then(() => "ok", (e: DemoHttpError) => e.message);
    const paid = (n: number) => {
      w.open.set(mk(n), { game: "block-puzzle", entry: 500, opener: a.account });
      return a.call({ op: "challenge", matchId: mk(n), to: b.account });
    };
    for (let n = 1; n <= 6; n++) expect(await paid(n)).toEqual({ status: "recorded" });
    const ids = Array.from({ length: 5 }, () => crypto.randomUUID());
    for (const id of ids.slice(0, 4)) expect(await a.call({ op: "free-open", id, to: b.account })).toMatchObject({ id, phase: "waiting" });
    expect(await paid(6)).toEqual({ status: "duplicate" });
    expect(await a.call({ op: "free-open", id: ids[3], to: b.account })).toMatchObject({ id: ids[3] });
    expect(await refused(a.call({ op: "free-open", id: ids[4], to: b.account }))).toBe("You can send 10 Challenges a day, free and paid together. Try again tomorrow.");
    expect(await paid(11)).toEqual({ status: "challenge-cap" });
    expect(await paid(1)).toEqual({ status: "duplicate" });
    expect(await b.call({ op: "free-open", id: ids[4], to: a.account })).toMatchObject({ id: ids[4] });
    w.advance(DAY);
    expect(await paid(12)).toEqual({ status: "recorded" });
  });

  it("goes only to a Friend, and both see it waiting", async () => {
    const { w, a, b } = await pair();
    const stranger = await w.player();
    expect(await code(a.call({ op: "free-open", id: crypto.randomUUID(), to: stranger.account }))).toBe("free-unavailable");
    const id = crypto.randomUUID();
    expect(await a.call({ op: "free-open", id, to: b.account })).toMatchObject({ id, phase: "waiting" });
    expect((await b.call({ op: "list" })).free).toMatchObject([{ id, opener: a.account, guest: b.account, phase: "waiting" }]);
    expect((await a.call({ op: "list" })).free).toMatchObject([{ id, phase: "waiting" }]);
    expect((await stranger.call({ op: "list" })).free).toEqual([]);
  });

  it("only the invited Friend accepts; retries never restart a clock; the server scores the moves", async () => {
    const { w, a, b } = await pair();
    const outsider = await w.player();
    const id = crypto.randomUUID();
    await a.call({ op: "free-open", id, to: b.account });
    expect(await a.call({ op: "free-open", id, to: b.account })).toMatchObject({ id, phase: "waiting" });
    const accept = { op: "free-accept", id };
    expect(await code(outsider.call(accept))).toBe("free-unavailable");
    expect(await code(a.call(accept))).toBe("free-unavailable");
    expect(await code(outsider.call({ op: "free-start", id }))).toBe("free-unavailable");
    expect(await a.call({ op: "free-start", id })).toMatchObject({ phase: "waiting", seed: "", ends: 0 });
    const [first, again] = await Promise.all([b.call(accept), b.call(accept)]);
    expect(again.playBy).toBe(first.playBy);
    w.advance(5_000);
    expect((await b.call(accept)).playBy).toBe(first.playBy);
    const play = { op: "free-play", id, moves: [{ piece: 0, x: 0, y: 0 }], score: 999_999 };
    expect(await a.call(play)).toMatchObject({ myRun: "ready", moves: [] });
    const [started, restarted] = await Promise.all([a.call({ op: "free-start", id }), a.call({ op: "free-start", id })]);
    expect(restarted.ends).toBe(started.ends);
    const placed = await a.call(play);
    expect(placed.scores[0]).toBeGreaterThan(0);
    expect(placed.scores[0]).toBeLessThan(999_999);
    expect(await a.call(play)).toMatchObject({ scores: placed.scores, moves: play.moves });
    expect(await a.call({ ...play, moves: [{ piece: 2, x: 3, y: 3 }] })).toMatchObject({ moves: play.moves });
    expect(await code(a.call({ ...play, moves: [...play.moves, { piece: 1, x: 9, y: 9 }] }))).toBe("free-unavailable");
  });

  it("takes moves up to 10 seconds after a Player's own 90 (a slow last upload), then refuses them, while the other's clock still runs", async () => {
    const { w, a, b } = await pair();
    const id = crypto.randomUUID();
    await a.call({ op: "free-open", id, to: b.account });
    await b.call({ op: "free-accept", id });
    await a.call({ op: "free-start", id });
    const one = [{ piece: 0, x: 0, y: 0 }];
    const two = [...one, { piece: 1, x: 4, y: 4 }];
    w.advance(98_000);
    await b.call({ op: "free-start", id });
    expect(await a.call({ op: "free-play", id, moves: one })).toMatchObject({ myRun: "playing", moves: one });
    w.advance(2_000);
    expect(await a.call({ op: "free-play", id, moves: two })).toMatchObject({ myRun: "done", moves: one });
    expect(await b.call({ op: "free-play", id, moves: two })).toMatchObject({ myRun: "playing", moves: two });
  });

  it("hides the other Player's score until both runs are done, then both read the same result", async () => {
    const { w, a, b } = await pair();
    const id = crypto.randomUUID();
    await a.call({ op: "free-open", id, to: b.account });
    await b.call({ op: "free-accept", id });
    const two = [{ piece: 0, x: 0, y: 0 }, { piece: 1, x: 4, y: 4 }];
    await a.call({ op: "free-start", id });
    const aPlayed = await a.call({ op: "free-play", id, moves: two });
    w.advance(FREE_RUN_MS + FREE_LATE_MS);
    expect(await a.call({ op: "free-read", id })).toMatchObject({ phase: "playing", myRun: "done", theirRun: "ready", scores: [aPlayed.scores[0], null], winner: null });
    w.advance(7_200_000);
    await b.call({ op: "free-start", id });
    const bPlayed = await b.call({ op: "free-play", id, moves: two.slice(0, 1) });
    expect(bPlayed).toMatchObject({ phase: "playing", theirRun: "done", scores: [null, bPlayed.scores[1]] });
    expect((await a.call({ op: "free-read", id })).scores).toEqual([aPlayed.scores[0], null]);
    w.advance(FREE_RUN_MS + FREE_LATE_MS);
    const results = [await a.call({ op: "free-read", id }), await b.call({ op: "free-read", id }), await b.call({ op: "free-accept", id })];
    for (const r of results) expect(r).toMatchObject({ phase: "finished", winner: a.account, scores: [aPlayed.scores[0], bPlayed.scores[1]] });
    expect((await b.call({ op: "list" })).free).toMatchObject([{ id, phase: "finished" }]);
  });

  it("says Not played, with no winner, when a Player hasn't played a day after acceptance", async () => {
    const { w, a, b } = await pair();
    const id = crypto.randomUUID();
    await a.call({ op: "free-open", id, to: b.account });
    await b.call({ op: "free-accept", id });
    w.advance(DAY - 1_000);
    await a.call({ op: "free-start", id });
    const played = await a.call({ op: "free-play", id, moves: [{ piece: 0, x: 0, y: 0 }] });
    w.advance(1_000);
    expect(await b.call({ op: "free-start", id })).toMatchObject({ phase: "playing", myRun: "unplayed", seed: "", ends: 0 });
    expect(await a.call({ op: "free-read", id })).toMatchObject({ phase: "playing", myRun: "playing", theirRun: "unplayed" });
    w.advance(FREE_RUN_MS + FREE_LATE_MS - 1_000);
    const results = [await a.call({ op: "free-read", id }), await b.call({ op: "free-start", id }), await b.call({ op: "free-play", id, moves: [{ piece: 0, x: 0, y: 0 }] })];
    for (const r of results) expect(r).toMatchObject({ phase: "not-played", winner: null, scores: [played.scores[0], null] });
    expect((await b.call({ op: "list" })).free).toMatchObject([{ id, phase: "not-played", myRun: "unplayed", theirRun: "done" }]);

    const neither = crypto.randomUUID();
    await a.call({ op: "free-open", id: neither, to: b.account });
    await b.call({ op: "free-accept", id: neither });
    w.advance(DAY);
    expect(await a.call({ op: "free-read", id: neither })).toMatchObject({ phase: "not-played", winner: null, scores: [null, null] });
  });

  it("each Player's 90 seconds start on their own Play, hours apart; the pieces stay hidden until then", async () => {
    const { w, a, b } = await pair();
    const id = crypto.randomUUID();
    await a.call({ op: "free-open", id, to: b.account });
    const accepted = await b.call({ op: "free-accept", id });
    expect(accepted).toMatchObject({ phase: "playing", seed: "", ends: 0, myRun: "ready", theirRun: "ready", playBy: NOW + DAY });
    w.advance(3_600_000);
    const bStart = await b.call({ op: "free-start", id });
    expect(bStart).toMatchObject({ myRun: "playing", ends: NOW + 3_600_000 + 90_000 });
    expect(bStart.seed).not.toBe("");
    expect(await a.call({ op: "free-read", id })).toMatchObject({ seed: "", ends: 0, myRun: "ready", theirRun: "playing" });
    w.advance(5 * 3_600_000);
    expect(await b.call({ op: "free-read", id })).toMatchObject({ phase: "playing", myRun: "done", theirRun: "ready" });
    const aStart = await a.call({ op: "free-start", id });
    expect(aStart).toMatchObject({ myRun: "playing", ends: NOW + 6 * 3_600_000 + 90_000, seed: bStart.seed });
    w.advance(1_000);
    expect((await a.call({ op: "free-start", id })).ends).toBe(aStart.ends);
  });

  it("is never a paid Challenge: nothing reaches the Match reads or the Challenge records", async () => {
    const { w, a, b } = await pair();
    let reads = 0;
    w.deps.openChallenge = async () => (reads++, null);
    const id = crypto.randomUUID();
    await a.call({ op: "free-open", id, to: b.account });
    await b.call({ op: "free-accept", id });
    await a.call({ op: "free-start", id });
    await a.call({ op: "free-play", id, moves: [{ piece: 0, x: 0, y: 0 }] });
    expect(reads).toBe(0);
    expect(w.store.challenges.size).toBe(0);
    expect((await b.call({ op: "list" })).challenges).toEqual([]);
  });

  it("closes on cancel or after a day, on retries too; only the opener cancels", async () => {
    const { w, a, b } = await pair();
    const cancelled = crypto.randomUUID();
    await a.call({ op: "free-open", id: cancelled, to: b.account });
    expect(await code(b.call({ op: "free-cancel", id: cancelled }))).toBe("free-unavailable");
    await a.call({ op: "free-cancel", id: cancelled });
    expect(await b.call({ op: "free-accept", id: cancelled })).toMatchObject({ phase: "cancelled", playBy: 0 });
    expect(await a.call({ op: "free-open", id: cancelled, to: b.account })).toMatchObject({ phase: "cancelled" });
    const expired = crypto.randomUUID();
    await a.call({ op: "free-open", id: expired, to: b.account });
    w.advance(DAY);
    expect(await b.call({ op: "free-accept", id: expired })).toMatchObject({ phase: "expired", playBy: 0 });
    expect((await b.call({ op: "list" })).free).toEqual([]);
  });

  it("a draw has no winner; a Friend removed after acceptance can still finish", async () => {
    const { w, a, b } = await pair();
    const id = crypto.randomUUID();
    await a.call({ op: "free-open", id, to: b.account });
    await b.call({ op: "free-accept", id });
    await a.call({ op: "remove", account: b.account });
    const play = { op: "free-play", id, moves: [{ piece: 0, x: 0, y: 0 }] };
    await Promise.all([a.call({ op: "free-start", id }), b.call({ op: "free-start", id })]);
    await Promise.all([a.call(play), b.call(play)]);
    w.advance(FREE_RUN_MS + FREE_LATE_MS);
    const r = await b.call({ op: "free-read", id });
    expect(r).toMatchObject({ phase: "finished", winner: null });
    expect(r.scores[0]).toBe(r.scores[1]);
  });

  it("a removed Friend can no longer accept", async () => {
    const { a, b } = await pair();
    const id = crypto.randomUUID();
    await a.call({ op: "free-open", id, to: b.account });
    await a.call({ op: "remove", account: b.account });
    expect(await code(b.call({ op: "free-accept", id }))).toBe("free-unavailable");
  });
});
