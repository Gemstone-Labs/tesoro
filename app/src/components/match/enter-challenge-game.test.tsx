import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChallengeAccept, enterGame } from "./EnterMatch";

const ANA = "3CypGMXD3iWa4DX9RTnuGH967GBSeL46NaM3CFU9NhJU";
const offer = (game: "holdem" | "trading-duel" | "block-puzzle") => ({ kind: "offer" as const, game, entry: 500, opener: ANA });
const link = { kind: "challenge-join" as const, id: `${ANA}-3` };

describe("a Challenge link names the Game it was opened in", () => {
  it("a Hold'em Challenge invites to Buckshot Hold'em", () => {
    const html = renderToStaticMarkup(<ChallengeAccept opener="Ana" offer={offer("holdem")} onAccept={() => undefined} />);
    expect(html).toContain("Ana challenged you to Buckshot Hold&#x27;em. You both put in 500 Gemas.");
  });

  it("a Trading Duel Challenge invites to Trading Duel", () => {
    expect(renderToStaticMarkup(<ChallengeAccept opener="Ana" offer={offer("trading-duel")} onAccept={() => undefined} />)).toContain("Ana challenged you to Trading Duel.");
  });

  it("a Block Burst Challenge still invites to Block Burst", () => {
    expect(renderToStaticMarkup(<ChallengeAccept opener="Ana" offer={offer("block-puzzle")} onAccept={() => undefined} />)).toContain("Ana challenged you to Block Burst.");
  });

  it("the page's Game (heading, Get Gemas, Practice) is the Challenge's once read, and none before", () => {
    expect(enterGame(link, offer("holdem"))).toBe("holdem");
    expect(enterGame(link, offer("trading-duel"))).toBe("trading-duel");
    expect(enterGame(link, { kind: "yours", game: "vanguard" })).toBe("vanguard");
    expect(enterGame(link, null)).toBeNull();
    expect(enterGame(link, "failed")).toBeNull();
  });

  it("Play now and a new Challenge keep the Game they were opened for", () => {
    expect(enterGame({ kind: "queue", entry: 500, game: "vanguard" }, null)).toBe("vanguard");
    expect(enterGame({ kind: "challenge-new", entry: 500 }, null)).toBe("block-puzzle");
  });
});
