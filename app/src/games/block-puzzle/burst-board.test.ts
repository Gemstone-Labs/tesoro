import { describe, expect, it } from "vitest";
import * as engine from "./engine";
import { NO_COLOR, emptyBoard, placeOn, replayBoard, type BurstBoard } from "./burst-board";

/** Plays `n` moves the way the page does (the first legal spot for the first unused piece), keeping every move. */
function playLive(seed: bigint, n: number) {
  let board = emptyBoard(seed);
  const moves: engine.Move[] = [];
  for (let i = 0; i < n; i++) {
    const move = firstLegal(board.st);
    if (!move) break;
    board = placeOn(board, move).board;
    moves.push(move);
  }
  return { board, moves };
}

function firstLegal(st: engine.State): engine.Move | null {
  const base = engine.handBase(st);
  for (let p = base; p < base + engine.HAND; p++) {
    if ((st.used >> (p - base)) & 1) continue;
    const piece = engine.pieceAt(st.seed, p);
    for (let y = 0; y < engine.SIZE; y++) for (let x = 0; x < engine.SIZE; x++) if (engine.fitsAt(st, piece, x, y)) return { piece: p, x, y };
  }
  return null;
}

const filled = (b: BurstBoard) => Array.from({ length: 64 }, (_, i) => ((b.st.occ >> BigInt(i)) & 1n) === 1n);

describe("a Block Burst board rebuilt from its move log (the reload)", () => {
  const seed = 0x5eed1234abcdn;

  it("shows every cell in the colour the live board showed, with the same score, lines and next pieces", () => {
    const live = playLive(seed, 20);
    expect(live.board.lines).toBeGreaterThan(0);
    const rebuilt = replayBoard(seed, live.moves);
    expect(rebuilt.colors).toEqual(live.board.colors);
    expect(rebuilt.st).toEqual(live.board.st);
    expect(rebuilt.lines).toBe(live.board.lines);
    expect(rebuilt.gemsCleared).toBe(live.board.gemsCleared);
    expect(engine.handBase(rebuilt.st)).toBe(engine.handBase(live.board.st));
  });

  it("colours each placed piece by its kind, so a resumed board is not one colour", () => {
    const { moves } = playLive(seed, 20);
    const rebuilt = replayBoard(seed, moves);
    const on = filled(rebuilt);
    rebuilt.colors.forEach((c, i) => expect(c === NO_COLOR).toBe(!on[i]));
    expect(new Set(rebuilt.colors.filter((c) => c !== NO_COLOR)).size).toBeGreaterThan(1);
  });

  it("paints the first piece's cells in its kind's colour", () => {
    const piece = engine.pieceAt(seed, 0);
    const { board } = placeOn(emptyBoard(seed), { piece: 0, x: 0, y: 0 });
    for (const c of engine.pieceCells(piece)) expect(board.colors[c.dy * engine.SIZE + c.dx]).toBe(piece.kind % 4);
    expect(board.colors.filter((c) => c !== NO_COLOR)).toHaveLength(engine.pieceCells(piece).length);
  });
});
