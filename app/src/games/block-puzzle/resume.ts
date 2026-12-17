import { emptyBoard, replayBoard, type BurstBoard } from "./burst-board";
import { engineStateOf, unpackMove, type OwnBoard } from "./live-chain";

/**
 * The board to resume a run on after a reload: the Seed and the move log, replayed with the same engine the program runs,
 * so every placed piece keeps its colour. A Board that has not moved yet resumes from its stored state. The replay must
 * agree with the Board's own score and move count, or the log is not the run the chain holds and nothing is resumed.
 */
export function resumeState(board: OwnBoard): BurstBoard {
  if (board.moves === 0) return { ...emptyBoard(board.seed), st: engineStateOf(board) };
  const moves = Array.from(board.log.subarray(0, board.moves), (b, i) => unpackMove(i, b));
  const replay = replayBoard(board.seed, moves);
  if (replay.st.score !== board.score || replay.st.moves !== board.moves) throw new Error("The move log does not replay to this Board.");
  return replay;
}
