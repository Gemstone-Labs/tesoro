import { apply, newState, pieceAt, pieceCells, SIZE, type Move, type MoveResult, type Piece, type State } from "./engine";

/** A cell no piece covers. */
export const NO_COLOR = 255;

/**
 * The board the page draws: the engine state plus what only the page tracks, each cell's colour (the kind of the piece that
 * filled it) and the run's line and gem counts. A reload rebuilds it from the Seed and the move log with `replayBoard`.
 */
export interface BurstBoard {
  st: State;
  colors: number[];
  lines: number;
  gemsCleared: number;
}

export const colorOf = (p: Piece) => p.kind % 4;

export const emptyBoard = (seed: bigint): BurstBoard => ({ st: newState(seed), colors: Array<number>(SIZE * SIZE).fill(NO_COLOR), lines: 0, gemsCleared: 0 });

/**
 * One placement. Throws `EngineFailure` for an illegal move. `clearedColors` holds the colour each cleared cell had, for the
 * clear animation.
 */
export function placeOn(board: BurstBoard, move: Move): { board: BurstBoard; result: MoveResult; piece: Piece; clearedColors: Map<number, number> } {
  const next = apply(board.st, move);
  const piece = pieceAt(board.st.seed, move.piece);
  const colors = board.colors.slice();
  for (const c of pieceCells(piece)) colors[(move.y + c.dy) * SIZE + move.x + c.dx] = colorOf(piece);
  const clearedColors = new Map<number, number>();
  for (let i = 0; i < SIZE * SIZE; i++) {
    if ((next.result.cleared >> BigInt(i)) & 1n) {
      clearedColors.set(i, colors[i]);
      colors[i] = NO_COLOR;
    }
  }
  return {
    board: { st: next.state, colors, lines: board.lines + next.result.lines, gemsCleared: board.gemsCleared + next.result.gems },
    result: next.result,
    piece,
    clearedColors,
  };
}

/** The board after `moves` from a fresh run on `seed`, exactly as live play left it. */
export function replayBoard(seed: bigint, moves: readonly Move[]): BurstBoard {
  return moves.reduce((b, m) => placeOn(b, m).board, emptyBoard(seed));
}
