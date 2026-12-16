import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/match/EnterMatch", () => ({ EnterMatch: () => null }));

import QueuePage from "./page";

const open = async (search: Record<string, string>) => (await QueuePage({ searchParams: Promise.resolve(search) } as never)).props;

describe("Queue page", () => {
  it("a Quick play link with one Game enters that Game, not the default", async () => {
    expect(await open({ entry: "500", games: "holdem" })).toMatchObject({ kind: "queue", game: "holdem", games: ["holdem"] });
  });

  it("a Quick play link with several Games keeps them in the fixed order", async () => {
    expect(await open({ games: "block-puzzle,vanguard" })).toMatchObject({ game: "vanguard", games: ["vanguard", "block-puzzle"] });
  });

  it("a Play now link enters its one Game", async () => {
    const props = await open({ game: "trading-duel" });
    expect(props).toMatchObject({ kind: "queue", game: "trading-duel" });
    expect(props).not.toHaveProperty("games");
  });

  it("a link with no Game enters Block Burst: Block Burst's Play again carries only the entry", async () => {
    expect(await open({ entry: "5" })).toMatchObject({ kind: "queue", game: "block-puzzle", entry: 5 });
  });
});
