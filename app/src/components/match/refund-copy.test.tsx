import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CANCELLING_NOTE, UNBEGUN_NOTE } from "@/lib/chain/match-status";
import { MatchResult, type MatchResultProps } from "./MatchResult";
import { MatchStage } from "./MatchStage";
import { winOf } from "@/lib/tournament/win";

const result: MatchResultProps = { game: "block-puzzle", outcome: "refunded", delta: 0, entry: 500, role: "player", backed: false, playAgainHref: "/play/queue", opponent: null };

describe("refunded result reason", () => {
  it("says the Player cancelled when this page sent the cancel", () => {
    expect(renderToStaticMarkup(<MatchResult {...result} cancelled />)).toContain("You cancelled before anyone joined");
  });
  it("says nobody joined for an unpaired Match this page did not cancel", () => {
    const html = renderToStaticMarkup(<MatchResult {...result} />);
    expect(html).toContain("Nobody joined, so your entry is back");
    expect(html).not.toContain("without a result");
  });
  it("keeps the neutral line for a paired Match", () => {
    expect(renderToStaticMarkup(<MatchResult {...result} opponent="Opp" />)).toContain("ended without a result");
  });
});

describe("cancelling stage", () => {
  it("never reads as an opponent or a table", () => {
    const html = renderToStaticMarkup(<MatchStage game="block-puzzle" kind="setup" step={CANCELLING_NOTE} entry={500} win={winOf(500, false)} me="Me" opponent={null} />);
    expect(html).toContain("Cancelling");
    expect(html).toContain("500 Gemas are on their way back");
    expect(html).not.toMatch(/opponent found|Waiting for a table|No table opened/i);
  });
});

describe("an assigned Match that never started (ticket 59)", () => {
  it("says so and when the entry comes back, not 'Get ready'", () => {
    const html = renderToStaticMarkup(<MatchStage game="holdem" kind="setup" step={UNBEGUN_NOTE} entry={500} win={winOf(500, false)} me="Me" opponent="Opp" deadline={Math.floor(Date.now() / 1000) + 86_400} />);
    expect(html).toContain("The Match never started");
    expect(html).toContain("after this table’s next Match");
    expect(html).not.toContain("Get ready");
  });
});
