import { randomBytes } from "node:crypto";
import { MAX_MOVES, replay, type Move, type State } from "@/games/block-puzzle/engine";
import { FREE_RUN_MS, type FreeChallengeView, type FreeRun, type FreeSummary } from "@/lib/friends/free";
import { DemoHttpError } from "../request-auth";
import { CHALLENGE_CAP_LINE } from "./rules";
import type { FriendsStore } from "./store";

/** How long a Free Challenge waits to be accepted, and then how long each Player has to play. */
export const FREE_WINDOW_MS = 86_400_000;
/**
 * How long after a Player's run ends their last moves are still taken. The page's clock ends at least one round trip before
 * this server's and sends the log at once, but that save can wait behind one already in flight: two slow phone requests of
 * about 5 seconds each. Every move is still replayed against the Seed, and a Free Challenge has nothing to win, so a page
 * that plays on into these seconds gains nothing worth refusing an honest Player's last moves for.
 */
export const FREE_LATE_MS = 10_000;
/** The last moment a Free Challenge can change, counted from when it was opened: accepted at the end of its window, then played at the end of the next. */
export const FREE_LAST_CHANGE_MS = 2 * FREE_WINDOW_MS + FREE_RUN_MS + FREE_LATE_MS;

/**
 * One stored Free Challenge (migration 0034_free_burst.sql). Times are epoch ms; `accepted` is null until the guest accepts.
 * `starts` and `logs` are [opener, guest], and a start is null until that Player taps Play.
 */
export interface FreeRow {
  id: string;
  opener: string;
  guest: string;
  created: number;
  version: number;
  seed: string;
  accepted: number | null;
  starts: [number | null, number | null];
  cancelled: boolean;
  logs: [Move[], Move[]];
}

export type FreeOpenStatus = "created" | "exists" | "not-friends" | "too-many";

type Side = 0 | 1;
const sideOf = (row: FreeRow, me: string): Side => (me === row.opener ? 0 : 1);
const withSide = <T,>(pair: [T, T], side: Side, value: T): [T, T] => (side === 0 ? [value, pair[1]] : [pair[0], value]);

function refuse(message = "This Free Challenge is unavailable. Check your Friends page."): never {
  throw new DemoHttpError(409, "free-unavailable", message);
}

function runOf(start: number | null, accepted: number, state: State, now: number): FreeRun {
  if (start === null) return now >= accepted + FREE_WINDOW_MS ? "unplayed" : "ready";
  return state.over || now >= start + FREE_RUN_MS + FREE_LATE_MS ? "done" : "playing";
}

/** Both Players' boards replayed from their logs, or null when a stored log no longer replays. */
function statesOf(row: FreeRow): [State, State] | null {
  const [a, b] = row.logs.map((log) => replay(BigInt(row.seed), log));
  return a.ok && b.ok ? [a.state, b.state] : null;
}

function inspect(row: FreeRow, mine: Side, now: number, states = statesOf(row) ?? refuse()): FreeChallengeView {
  const { accepted } = row;
  const runs = accepted === null ? (["ready", "ready"] as const) : ([0, 1] as const).map((s) => runOf(row.starts[s], accepted, states[s], now));
  const phase: FreeChallengeView["phase"] = row.cancelled
    ? "cancelled"
    : accepted === null
      ? now >= row.created + FREE_WINDOW_MS
        ? "expired"
        : "waiting"
      : runs.every((r) => r === "done")
        ? "finished"
        : runs.every((r) => r === "done" || r === "unplayed")
          ? "not-played"
          : "playing";
  const over = phase === "finished" || phase === "not-played";
  const score = (side: Side) => (row.starts[side] !== null && (side === mine || over) ? states[side].score : null);
  const winner = phase !== "finished" || states[0].score === states[1].score ? null : states[0].score > states[1].score ? row.opener : row.guest;
  const myStart = row.starts[mine];
  return {
    id: row.id,
    opener: row.opener,
    guest: row.guest,
    phase,
    myRun: runs[mine],
    theirRun: runs[1 - mine],
    seed: myStart === null ? "" : row.seed,
    moves: row.logs[mine],
    scores: [score(0), score(1)],
    ends: myStart === null ? 0 : myStart + FREE_RUN_MS,
    playBy: accepted === null ? 0 : accepted + FREE_WINDOW_MS,
    now,
    winner,
  };
}

/** The Friends page list: open and finished Challenges, not cancelled or expired ones, nor one whose stored moves no longer replay. */
export function summaries(rows: FreeRow[], me: string, now: number): FreeSummary[] {
  return rows.flatMap((row) => {
    const states = statesOf(row);
    if (!states) return [];
    const { id, opener, guest, phase, myRun, theirRun } = inspect(row, sideOf(row, me), now, states);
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
 * Every Free Challenge action (op free-open, free-read, free-accept, free-cancel, free-start, free-play) for `me`.
 * Changes are compare-and-swap on the row's version, so a retry or a second tab can't restart a clock or rewrite a saved move.
 */
export async function freeAction(store: FriendsStore, me: string, b: Record<string, unknown>, clock: () => number): Promise<FreeChallengeView> {
  const { id, op } = b;
  if (typeof id !== "string" || !UUID.test(id)) refuse();
  if (op === "free-open") {
    if (typeof b.to !== "string" || b.to === me) refuse();
    const status = await store.openFree({
      id,
      opener: me,
      guest: b.to,
      created: clock(),
      version: 0,
      seed: randomBytes(8).readBigUInt64LE().toString(),
      accepted: null,
      starts: [null, null],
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
    const side = sideOf(row, me);
    const view = inspect(row, side, now);
    if (op === "free-open" && (me !== row.opener || row.guest !== b.to)) refuse();
    if (op === "free-accept" && me !== row.guest) refuse();
    if (op === "free-cancel" && me !== row.opener) refuse();
    const next: FreeRow = { ...row, version: row.version + 1 };
    if (op === "free-accept" && view.phase === "waiting") {
      next.accepted = now;
    } else if (op === "free-cancel" && view.phase === "waiting") {
      next.cancelled = true;
    } else if (op === "free-start" && view.myRun === "ready" && view.phase === "playing") {
      next.starts = withSide(row.starts, side, now);
    } else if (op === "free-play" && view.myRun === "playing") {
      const moves = parseMoves(b.moves);
      if (moves.length <= view.moves.length) return view;
      if (view.moves.some((m, j) => !sameMove(m, moves[j]))) refuse();
      next.logs = withSide(row.logs, side, moves);
    } else return view;
    const result = inspect(next, side, now);
    if (await store.saveFree(next)) return result;
  }
  refuse();
}
