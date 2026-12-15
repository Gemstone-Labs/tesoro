import { createHash, randomBytes } from "node:crypto";
import { parseAccountKey, accountKeyOf } from "@/lib/chain/account-key";
import type { GameId } from "@/lib/mock/types";
import { parseMatchKey } from "@/server/history/match-key";
import { DemoHttpError, NonceStore, envFromProcess, verifySignedRequest, type AuthEnv } from "../request-auth";
import { CHALLENGE_CAP_LINE, LINK_REDEEMS_PER_DAY, MAX_CHALLENGES_PER_DAY, SESSION_DAYS, isLinkCode, newLinkCode } from "./rules";
import type { FriendsList, FriendsSession, FriendsStore } from "./store";
import type { FreeSummary } from "@/lib/friends/free";
import { FREE_LAST_CHANGE_MS, freeAction, summaries } from "./free";

const DAY_MS = 24 * 60 * 60 * 1000;

/** An open friend Challenge, as read from the chain. */
export interface OpenChallenge {
  game: GameId;
  /** Whole Gemas. */
  entry: number;
  /** Account key of the Player who opened it. */
  opener: string;
}

export interface FriendsDeps {
  store: FriendsStore;
  /** The Challenge Match if it is open, before its deadline, with its second seat free, else null. */
  openChallenge: (matchId: string) => Promise<OpenChallenge | null>;
  /** The same for many Matches in one read (the list); falls back to one read each. */
  openChallenges?: (matchIds: string[]) => Promise<(OpenChallenge | null)[]>;
  now?: () => number;
  env?: AuthEnv;
  newCode?: () => string;
  newToken?: () => string;
}

/** `__Host-` keeps it to this exact host and needs HTTPS; plain http (local dev, a phone preview) uses the bare name. */
export const sessionCookieName = (https: boolean) => (https ? "__Host-tesoro-friends" : "tesoro-friends");

export function sessionCookie(name: string, token: string, maxAgeSecs: number, https: boolean): string {
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSecs}${https ? "; Secure" : ""}`;
}

/** Whether the browser reached us over HTTPS (Vercel and other proxies say so in x-forwarded-proto). */
export const requestIsHttps = (request: Request) => (request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(":", "")).split(",")[0].trim() === "https";

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const sessionNonces = new NonceStore();

/**
 * Starts a Friends session: one wallet signature (scope tesoro-friends, step session) for 30 days. The
 * nonce is also stored with the session, so a signature can't be replayed on another server instance.
 */
export async function startSession(deps: FriendsDeps, body: unknown, authorization: string | null): Promise<{ account: string; token: string; maxAgeSecs: number }> {
  const now = (deps.now ?? Date.now)();
  const req = await verifySignedRequest("tesoro-friends", ["session"] as const, body, authorization, { nonces: sessionNonces, env: deps.env, now });
  const token = (deps.newToken ?? (() => randomBytes(32).toString("base64url")))();
  const authority = req.address.toBase58();
  const session: FriendsSession = { account: accountKeyOf(authority), authority, privySub: req.sub, expiresAt: now + SESSION_DAYS * DAY_MS };
  const nonce = (body as { nonce: string }).nonce;
  if (!(await deps.store.createSession(hashToken(token), session, nonce))) throw new DemoHttpError(401, "replayed", "Request already used. Try again.");
  return { account: session.account, token, maxAgeSecs: SESSION_DAYS * 24 * 60 * 60 };
}

export interface FriendsContext {
  /** The session cookie's value, if any. */
  token: string | null;
  authorization: string | null;
  origin: string | null;
  host: string | null;
}

export interface FriendsView extends FriendsList {
  me: string;
  /** Free Challenges I sent or got, still open or finished. */
  free: FreeSummary[];
  challenges: (FriendsList["challenges"][number] & { game: GameId; entry: number })[];
  /** Waiting requests + open Challenges (paid and free) for me + new Friends I haven't seen. */
  badge: number;
}

const redeems = new Map<string, { day: number; n: number }>();

function account(raw: unknown): string {
  const k = typeof raw === "string" ? parseAccountKey(raw) : null;
  if (!k) throw new DemoHttpError(400, "bad-request", "Not an Account.");
  return k.key.toBase58();
}

async function session(deps: FriendsDeps, ctx: FriendsContext, now: number): Promise<{ s: FriendsSession; hash: string }> {
  const env = deps.env ?? envFromProcess();
  // Every change is a POST from our own pages: a cross-site form or script can't ride the cookie.
  let sameSite = false;
  try {
    sameSite = !!ctx.origin && !!ctx.host && new URL(ctx.origin).host === ctx.host;
  } catch {
    sameSite = false;
  }
  if (!sameSite) throw new DemoHttpError(403, "bad-origin", "Request refused.");
  if (!ctx.token) throw new DemoHttpError(401, "no-session", "Sign in to Friends to continue.");
  const hash = hashToken(ctx.token);
  const s = await deps.store.getSession(hash, now);
  if (!s) throw new DemoHttpError(401, "no-session", "Sign in to Friends to continue.");
  if (env.privyAppId && !env.devWallet) {
    const token = ctx.authorization?.replace(/^Bearer\s+/i, "");
    const sub = token ? await env.verifyToken(token, env.privyAppId) : null;
    // Signed out of Privy, or a different person signed in on this browser: the session ends with it.
    if (!sub || sub !== s.privySub) throw new DemoHttpError(401, "no-session", "Sign in to Friends to continue.");
  }
  return { s, hash };
}

/** Every Friends action for the signed-in Account (body.op). Answers plain statuses; the list is its own op. */
export async function handleFriends(deps: FriendsDeps, body: unknown, ctx: FriendsContext): Promise<{ result: unknown; signOut?: boolean }> {
  const now = (deps.now ?? Date.now)();
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const { s, hash } = await session(deps, ctx, now);
  const me = s.account;
  const newCode = deps.newCode ?? newLinkCode;
  switch (b.op) {
    case "free-open":
    case "free-read":
    case "free-accept":
    case "free-cancel":
    case "free-start":
    case "free-play":
      return { result: await freeAction(deps.store, me, b.op === "free-open" ? { ...b, to: account(b.to) } : b, deps.now ?? Date.now) };
    case "list":
      return { result: await view(deps, me, now) };
    case "request": {
      const r = await deps.store.request(me, account(b.to), now);
      return { result: { status: r.status } };
    }
    case "accept":
      return { result: { status: await deps.store.accept(me, account(b.from), now) } };
    case "decline":
      await deps.store.decline(me, account(b.from), now);
      return { result: { status: "declined" } };
    case "remove":
      await deps.store.remove(me, account(b.account));
      return { result: { status: "removed" } };
    case "link":
      return { result: { code: await deps.store.link(me, newCode()) } };
    case "reset-link":
      return { result: { code: await deps.store.resetLink(me, newCode()) } };
    case "redeem": {
      if (!isLinkCode(b.code)) return { result: { status: "gone" } };
      const day = Math.floor(now / DAY_MS);
      const used = redeems.get(me);
      const n = used?.day === day ? used.n : 0;
      if (n >= LINK_REDEEMS_PER_DAY) throw new DemoHttpError(429, "too-many", "Too many Friend links today. Try again tomorrow.");
      redeems.set(me, { day, n: n + 1 });
      const r = await deps.store.redeem(me, b.code, now);
      return { result: r };
    }
    case "challenge": {
      const matchId = typeof b.matchId === "string" && parseMatchKey(b.matchId) ? b.matchId : null;
      if (!matchId) throw new DemoHttpError(400, "bad-request", "Malformed request.");
      const to = account(b.to);
      const open = await deps.openChallenge(matchId);
      if (!open || open.opener !== me) throw new DemoHttpError(400, "not-your-challenge", "That Challenge isn't open.");
      const r = await deps.store.challenge(me, to, matchId, now);
      return { result: { status: r.status } };
    }
    case "challenge-check":
      if ((await deps.store.challengesToday(me, now)) >= MAX_CHALLENGES_PER_DAY) throw new DemoHttpError(409, "challenge-cap", CHALLENGE_CAP_LINE);
      return { result: { status: "room" } };
    case "seen":
      await deps.store.markSeen(me);
      return { result: { status: "seen" } };
    case "sign-out":
      await deps.store.deleteSession(hash);
      return { result: { status: "signed-out" }, signOut: true };
    default:
      throw new DemoHttpError(400, "bad-request", "Malformed request.");
  }
}

async function view(deps: FriendsDeps, me: string, now: number): Promise<FriendsView> {
  const list = await deps.store.list(me, now);
  const ids = list.challenges.map((c) => c.matchId);
  const opens = ids.length
    ? await (deps.openChallenges ?? ((xs: string[]) => Promise.all(xs.map((x) => deps.openChallenge(x).catch(() => null)))))(ids).catch(() => ids.map(() => null))
    : [];
  const challenges = list.challenges
    .map((c, i) => {
      const open = opens[i];
      return open && open.opener === c.from ? { ...c, game: open.game, entry: open.entry } : null;
    })
    .filter((c): c is NonNullable<typeof c> => c !== null);
  // A result stays listed for a day after the last moment one can land.
  const free = summaries(await deps.store.listFree(me, now - FREE_LAST_CHANGE_MS - DAY_MS), me, now);
  const freeForMe = free.filter((f) => f.guest === me && f.phase === "waiting").length;
  return { me, ...list, free, challenges, badge: list.incoming.length + challenges.length + freeForMe + list.friends.filter((f) => f.isNew).length };
}
