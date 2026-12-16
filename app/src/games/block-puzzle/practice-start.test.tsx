import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BlockPuzzleGame, type MatchRun } from "./BlockPuzzleGame";
import { winOf } from "@/lib/tournament/win";

describe("Block Burst practice", () => {
  it("opens on the board with no rules card or Start button (it counts 3-2-1 by itself)", () => {
    const html = renderToStaticMarkup(<BlockPuzzleGame />);
    expect(html).toContain("bpx");
    expect(html).not.toContain("Start practice");
    expect(html).not.toContain("bp-rules");
  });

  it("renders the table-clock Match contract and status footer", () => {
    const reported: string[] = [];
    const run: MatchRun = {
      seed: 22n,
      remainingMs: () => 90_000,
      entry: 25,
      win: winOf(25, true),
      onMove: () => { reported.push("move"); },
      onEnd: () => { reported.push("end"); },
    };
    const html = renderToStaticMarkup(<BlockPuzzleGame run={run} matchPanel={<span>Waiting for opponent</span>} />);
    expect(html).toContain("Waiting for opponent");
    expect(html).toContain('aria-label="Pot 50 Gemas, entry 25"');
    expect(html).toContain('class="bp-ready-grid"');
    expect(html).toContain('class="bp-clear-grid"');
    expect(html).not.toContain("Test vibration");
    expect(reported).toEqual([]);
  });

  it("a public Match's HUD shows the TXP a win earns, not a Pot of Gemas", () => {
    const run: MatchRun = { seed: 22n, remainingMs: () => 90_000, entry: 5, win: winOf(5, false), onMove: () => undefined, onEnd: () => undefined };
    const html = renderToStaticMarkup(<BlockPuzzleGame run={run} />);
    expect(html).toContain('aria-label="Win 500 TXP, entry 5 Gemas"');
    expect(html).not.toContain("Pot");
  });

  it("a Free Challenge's HUD says Free, with no Pot, TXP or Gemas", () => {
    const run: MatchRun = { seed: 22n, remainingMs: () => 90_000, entry: 0, win: { kind: "free" }, onMove: () => undefined, onEnd: () => undefined };
    const html = renderToStaticMarkup(<BlockPuzzleGame run={run} />);
    expect(html).toContain(">Free<");
    expect(html).not.toMatch(/Pot|TXP|Gemas/);
  });

});
