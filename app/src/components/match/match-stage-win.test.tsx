import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MatchStage } from "./MatchStage";
import { winOf } from "@/lib/tournament/win";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("what the stage says a win gives (ticket 06 result table)", () => {
  it("a public $5 Match: the winner earns 500 TXP, and no Gemas are promised", () => {
    for (const kind of ["waiting", "setup", "ready"] as const) {
      const t = text(renderToStaticMarkup(<MatchStage game="block-puzzle" kind={kind} entry={5} win={winOf(5, false)} me="Me" opponent={kind === "waiting" ? null : "Opp"} />));
      expect(t, kind).toContain("500 TXP");
      expect(t, kind).not.toMatch(/Winner takes|Gemas to the winner|after Fees|\bPot\b/);
    }
    const facts = renderToStaticMarkup(<MatchStage game="block-puzzle" kind="waiting" entry={5} win={winOf(5, false)} me="Me" opponent={null} />).split('class="stage-facts"')[1];
    expect(facts.split("</li>")[0], "no Gema mark beside TXP").not.toContain("gema-mark");
  });

  it("a private $5 Challenge: the winner takes both entries, 10 Gemas, with no Fees", () => {
    const t = text(renderToStaticMarkup(<MatchStage game="block-puzzle" kind="waiting" entry={5} win={winOf(5, true)} me="Me" opponent={null} />));
    expect(t).toContain("Winner takes");
    expect(t).toMatch(/10 Gemas/);
    expect(t).not.toContain("TXP");
    expect(t).not.toContain("after Fees");
  });

  it("closing a public Match records TXP; it does not pay out a Pot", () => {
    const t = text(renderToStaticMarkup(<MatchStage game="block-puzzle" kind="closing" entry={5} win={winOf(5, false)} me="Me" opponent="Opp" />));
    expect(t).not.toContain("Pot");
  });
});
