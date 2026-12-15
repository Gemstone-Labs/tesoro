import { randomBytes } from "node:crypto";
import { MAX_MOVES, replay, type Move, type State } from "@/games/block-puzzle/engine";
import type { FreeMatch, FreeRun, FreeSummary } from "@/lib/friends/free";
import { DemoHttpError } from "../request-auth";
import { CHALLENGE_CAP_LINE } from "./rules";
import type { FriendsStore } from "./store";

/** How long an invitation waits to be accepted, and then how long each Player has to play. */
export const FREE_INVITE_MS = 86_400_000;
export const FREE_RUN_MS = 90_000;
/**
 * How long after a Player's 90 seconds their last moves are still taken. The page's clock ends at least one round trip before
 * this server's and sends the log at once, but that save can wait behind one already in flight: two slow phone requests of
 * about 5 seconds each. Every move is still replayed against the Seed, and a Free Challenge has nothing to win, so a page
 * that plays on into these seconds gains nothing worth refusing an honest Player's last moves for.
 */
export const FREE_LATE_MS = 10_000;

/**
 * One stored Free Challenge (migration 0034_free_burst.sql). Times are epoch ms. `accepted` is 0 until the guest accepts;
 * `starts` and `logs` are [opener, guest], and a start is 0 until that Player taps Play.
 */
export interface FreeRow {
  id: string;
  opener: string;
  guest: string;
  created: number;
  version: number;
  seed: string;
  accepted: number;
  starts: [number, number];
  cancelled: boolean;
  logs: [Move[], Move[]];
}

export type FreeInviteStatus = "created" | "exists" | "not-friends" | "too-many";

function refuse(message = "This free Challenge is unavailable. Check your Friends page."): never {
  throw new DemoHttpError(409, "free-unavailable", message);
}

function runOf(row: FreeRow, side: 0 | 1, state: State, now: number): FreeRun {
  const start = row.starts[side];
  if (!start) return now >= row.accepted + FREE_INVITE_MS ? "unplayed" : "ready";
  return state.over || now >= start + FREE_RUN_MS + FREE_LATE_MS ? "done" : "playing";
}

/** Both Players' boards replayed from their logs, or null when a stored log no longer replays. */
function statesOf(row: FreeRow): [State, State] | null {
  const [a, b] = row.logs.map((log) => replay(BigInt(row.seed), log));
  return a.ok && b.ok ? [a.state, b.state] : null;
}

function inspect(row: FreeRow, me: string, now: number, states = statesOf(row) ?? refuse()): FreeMatch {
  const mine: 0 | 1 = me === row.opener ? 0 : 1;
  const runs = [runOf(row, 0, states[0], now), runOf(row, 1, states[1], now)];
  const phase: FreeMatch["phase"] = row.cancelled
    ? "cancelled"
    : !row.accepted
      ? now >= row.created + FREE_INVITE_MS
        ? "expired"
        : "waiting"
      : runs.every((r) => r === "done")
        ? "finished"
        : runs.every((r) => r === "done" || r === "unplayed")
          ? "not-played"
          : "playing";
  const over = phase === "finished" || phase === "not-played";
  const score = (side: 0 | 1) => (row.starts[side] && (side === mine || over) ? states[side].score : null);
  const scores: FreeMatch["scores"] = [score(0), score(1)];
  const winner = phase !== "finished" || states[0].score === states[1].score ? null : states[0].score > states[1].score ? row.opener : row.guest;
  return {
    id: row.id,
    opener: row.opener,
    guest: row.guest,
    phase,
    myRun: row.accepted ? runs[mine] : "ready",
    theirRun: row.accepted ? runs[1 - mine] : "ready",
    seed: row.starts[mine] ? row.seed : "",
    moves: row.logs[mine],
    scores,
    ends: row.starts[mine] && row.starts[mine] + FREE_RUN_MS,
    playBy: row.accepted && row.accepted + FREE_INVITE_MS,
    now,
    winner,
    entry: 0,
    txp: 0,
    prizeEligible: false,
  };
}

/** The Friends page list: open and finished Challenges, not cancelled or expired ones, nor one whose stored moves no longer replay. */
export function summaries(rows: FreeRow[], me: string, now: number): FreeSummary[] {
  return rows
    .flatMap((row) => {
      const states = statesOf(row);
      if (!states) return [];
      const { id, opener, guest, phase, myRun, theirRun } = inspect(row, me, now, states);
      return phase === "expired" || phase === "cancelled" ? [] : [{ id, opener, guest, phase, myRun, theirRun }];
    });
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
 * Every Free Challenge action (op free-invite, free-read, free-accept, free-cancel, free-start, free-play) for `me`.
 * Changes are compare-and-swap on the row's version, so a retry or a second tab can't restart a clock or rewrite a saved move.
 */
export async function freeAction(store: FriendsStore, me: string, b: Record<string, unknown>, clock: () => number): Promise<FreeMatch> {
  const { id, op } = b;
  if (typeof id !== "string" || !UUID.test(id)) refuse();
  if (op === "free-invite") {
    if (typeof b.to !== "string" || b.to === me) refuse();
    const status = await store.inviteFree({
      id,
      opener: me,
      guest: b.to,
      created: clock(),
      version: 0,
      seed: randomBytes(8).readBigUInt64LE().toString(),
      accepted: 0,
      starts: [0, 0],
      cancelled: false,
      logs: [[], []],
    });
    if (status === "too-many") refuse(CHALLENGE_CAP_LINE);
    if (status === "not-friends") refuse();
  }
  for (let i = 0; i < 6; i++) {
    const row = await store.readFree(id);
    if (!row || (row.opener !== me && row.guest !== me)) refuse();
    const now = clock();
    const match = inspect(row, me, now);
    const side = me === row.opener ? 0 : 1;
    if (op === "free-invite" && (me !== row.opener || row.guest !== b.to)) refuse();
    if (op === "free-accept" && me !== row.guest) refuse();
    if (op === "free-cancel" && me !== row.opener) refuse();
    const next: FreeRow = { ...row, version: row.version + 1 };
    if (op === "free-accept" && match.phase === "waiting") {
      next.accepted = now;
    } else if (op === "free-cancel" && match.phase === "waiting") {
      next.cancelled = true;
    } else if (op === "free-start" && match.myRun === "ready" && match.phase === "playing") {
      next.starts = side === 0 ? [now, row.starts[1]] : [row.starts[0], now];
    } else if (op === "free-play" && match.myRun === "playing") {
      const moves = parseMoves(b.moves);
      if (moves.length <= match.moves.length) return match;
      if (match.moves.some((m, j) => !sameMove(m, moves[j]))) refuse();
      next.logs = side === 0 ? [moves, row.logs[1]] : [row.logs[0], moves];
    } else return match;
    const result = inspect(next, me, now);
    if (await store.saveFree(next)) return result;
  }
  refuse();
}
