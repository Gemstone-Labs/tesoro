import { randomBytes } from "node:crypto";
import { MAX_MOVES, replay, type Move } from "@/games/block-puzzle/engine";
import type { FreeMatch, FreeSummary } from "@/lib/friends/free";
import { DemoHttpError } from "../request-auth";
import type { FriendsStore } from "./store";

export const FREE_INVITE_MS = 86_400_000;
export const FREE_RUN_MS = 90_000;
/** Moves placed in the last second can still be on their way when the clock ends. */
export const FREE_LATE_MS = 3_000;

/** One stored Free Challenge (migration 0034_free_burst.sql). Times are epoch ms; `ends` is 0 until accepted. */
export interface FreeRow {
  id: string;
  opener: string;
  guest: string;
  created: number;
  version: number;
  seed: string;
  ends: number;
  cancelled: boolean;
  logs: [Move[], Move[]];
}

export type FreeInviteStatus = "created" | "exists" | "not-friends" | "too-many";

function refuse(message = "This free Challenge is unavailable. Check your Friends page."): never {
  throw new DemoHttpError(409, "free-unavailable", message);
}

function inspect(row: FreeRow, me: string, now: number): FreeMatch {
  const states = row.logs.map((log) => {
    const r = replay(BigInt(row.seed), log);
    if (!r.ok) refuse();
    return r.state;
  });
  const scores: [number, number] = [states[0].score, states[1].score];
  const phase: FreeMatch["phase"] = row.cancelled
    ? "cancelled"
    : !row.ends
      ? now >= row.created + FREE_INVITE_MS
        ? "expired"
        : "waiting"
      : now >= row.ends + FREE_LATE_MS || states.every((s) => s.over)
        ? "finished"
        : "playing";
  const winner = phase !== "finished" || scores[0] === scores[1] ? null : scores[0] > scores[1] ? row.opener : row.guest;
  return {
    id: row.id,
    opener: row.opener,
    guest: row.guest,
    phase,
    seed: row.ends ? row.seed : "",
    moves: row.logs[me === row.opener ? 0 : 1],
    scores,
    ends: row.ends,
    now,
    winner,
    entry: 0,
    txp: 0,
    prizeEligible: false,
  };
}

/** The Friends page list: open and finished Challenges, not cancelled or expired ones. */
export function summaries(rows: FreeRow[], me: string, now: number): FreeSummary[] {
  return rows
    .map((row) => {
      const { id, opener, guest, phase } = inspect(row, me, now);
      return { id, opener, guest, phase };
    })
    .filter((r) => r.phase !== "expired" && r.phase !== "cancelled");
}

function parseMoves(raw: unknown): Move[] {
  if (!Array.isArray(raw) || raw.length > MAX_MOVES) refuse();
  return raw.map((m) => {
    if (!m || typeof m !== "object" || ![m.piece, m.x, m.y].every(Number.isInteger)) refuse();
    return { piece: m.piece, x: m.x, y: m.y };
  });
}

const sameMove = (a: Move, b: Move) => a.piece === b.piece && a.x === b.x && a.y === b.y;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

/**
 * Every Free Challenge action (op free-invite, free-read, free-accept, free-cancel, free-play) for `me`. Changes are
 * compare-and-swap on the row's version, so a retry or a second tab can't restart the clock or rewrite a saved move.
 */
export async function freeAction(store: FriendsStore, me: string, b: Record<string, unknown>, clock: () => number): Promise<FreeMatch> {
  const { id, op } = b;
  if (typeof id !== "string" || !UUID.test(id)) refuse();
  if (op === "free-invite") {
    if (typeof b.to !== "string" || b.to === me) refuse();
    const status = await store.inviteFree({ id, opener: me, guest: b.to, created: clock(), version: 0, seed: randomBytes(8).readBigUInt64LE().toString(), ends: 0, cancelled: false, logs: [[], []] });
    if (status === "too-many") refuse("Too many free Challenges today. Try again tomorrow.");
    if (status === "not-friends") refuse();
  }
  for (let i = 0; i < 6; i++) {
    const row = await store.readFree(id);
    if (!row || (row.opener !== me && row.guest !== me)) refuse();
    const now = clock();
    const match = inspect(row, me, now);
    if (op === "free-invite" && (me !== row.opener || row.guest !== b.to)) refuse();
    if (op === "free-accept" && me !== row.guest) refuse();
    if (op === "free-cancel" && me !== row.opener) refuse();
    const next: FreeRow = { ...row, version: row.version + 1 };
    if (op === "free-accept" && match.phase === "waiting") {
      next.ends = now + FREE_RUN_MS;
    } else if (op === "free-cancel" && match.phase === "waiting") {
      next.cancelled = true;
    } else if (op === "free-play" && match.phase === "playing") {
      const moves = parseMoves(b.moves);
      if (moves.length <= match.moves.length) return match;
      if (match.moves.some((m, j) => !sameMove(m, moves[j]))) refuse();
      next.logs = me === row.opener ? [moves, row.logs[1]] : [row.logs[0], moves];
    } else return match;
    const result = inspect(next, me, now);
    if (await store.saveFree(next)) return result;
  }
  refuse();
}
