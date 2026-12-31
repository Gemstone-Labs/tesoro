import { canMove, type Merged } from "./queue";
import type { ChainMatch } from "./read";

export interface QueueMerge {
  /** "moving": the refund and join are under way; "failed": the move stopped half way (see `error`); "unread": the looks keep failing. */
  phase: "idle" | "moving" | "failed" | "unread";
  error: string | null;
  /** What the move is doing now (plain words), while moving. */
  step?: string;
}

export interface MergeIo {
  /** Fresh read of the Match this page shows. */
  fetchMine(): Promise<ChainMatch | null>;
  /** `onMove` fires once a move is certain; `onStep` reports progress. */
  merge(mine: ChainMatch, on: { onMove(): void; onStep(s: string): void }): Promise<Merged>;
  set(s: QueueMerge): void;
  /** Goes to the Match the Player now sits in. Only called while the Player is still on this page. */
  navigate(id: string): void;
  /** Whether the Player is still on the page of the Match that was checked. */
  stillHere(): boolean;
}

/**
 * One look for an older Match from the waiting page. Nothing happens unless the Player is alone in an unbacked Queue Match.
 * Once a move is certain the page shows "moving" (so the refund of the abandoned Match never flashes up as its own screen); a
 * move that finds nothing leaves the page as it was, and one that stops half way says so.
 * "unread": a read failed before the move was certain. Nothing is sent until then, so nothing changed and the page looks again.
 */
export async function checkForOlder(io: MergeIo): Promise<"keep" | "unread" | "over"> {
  let moving = false;
  try {
    const mine = await io.fetchMine();
    if (!mine) return "keep";
    // Paired, a Challenge, Backed or closed: a Match never goes back to being alone, so the page can stop looking for good.
    if (!canMove(mine)) return "over";
    const merged = await io.merge(mine, {
      onMove: () => {
        moving = true;
        io.set({ phase: "moving", error: null });
      },
      onStep: (step) => io.set({ phase: "moving", error: null, step }),
    });
    if (!merged.moved) {
      io.set({ phase: "idle", error: null });
      return "keep";
    }
    if (io.stillHere()) io.navigate(merged.entered.id);
    return "over";
  } catch (e) {
    if (!moving) return "unread";
    io.set({ phase: "failed", error: e instanceof Error ? e.message : "Something went wrong while moving you to an older Match." });
    return "over";
  }
}
