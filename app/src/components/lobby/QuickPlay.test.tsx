import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { quickGamesFromParam } from "@/lib/games";
import { QuickPlayView } from "./QuickPlay";
import { quickPlayHref } from "./quick-play-link";

describe("Quick play link", () => {
  it("lists the chosen Games in the fixed order whatever order they were ticked in", () => {
    expect(quickPlayHref(["block-puzzle", "holdem"], 500)).toBe("/play/queue?entry=500&games=holdem,block-puzzle");
  });

  it("round-trips through the Queue page's parser and drops names that are not head-to-head Games", () => {
    expect(quickGamesFromParam("block-puzzle,railcar,vanguard,nope")).toEqual(["vanguard", "block-puzzle"]);
    expect(quickGamesFromParam(undefined)).toEqual([]);
  });
});

describe("QuickPlayView", () => {
  const view = (chosen: string[]) => renderToStaticMarkup(<QuickPlayView chosen={new Set(chosen as never[])} entry={500 as never} onToggle={() => {}} onEntry={() => {}} />);

  it("shows every Game ticked or not, and the link with the ticked Games", () => {
    const html = view(["holdem", "vanguard"]);
    expect(html).toContain("Vanguard");
    expect(html).toContain("Block Burst");
    expect(html).toContain('href="/play/queue?entry=500&amp;games=vanguard,holdem"');
    expect(html).toContain("the Game with the most Players waiting");
  });

  it("starts with one Game ticked", () => {
    const html = view(["holdem"]);
    expect(html).toContain('href="/play/queue?entry=500&amp;games=holdem"');
    expect(html).not.toContain("Tick at least");
  });

  it("holds the button back and says why with no Game ticked", () => {
    const html = view([]);
    expect(html).not.toContain("/play/queue");
    expect(html).toContain("Tick at least one Game");
  });
});
