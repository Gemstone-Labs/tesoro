import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./useQueue", () => ({ useQueue: () => null }));
vi.mock("@/lib/account", () => ({ useAccount: () => ({ auth: { status: "signed-out" }, snapshot: null }) }));

const { GameGrid } = await import("./GameGrid");

describe("GameGrid", () => {
  it("shows every live Game as a tile that opens its page, with no Play now on the tile", () => {
    const html = renderToStaticMarkup(<GameGrid />);
    for (const name of ["Vanguard", "Buckshot Hold", "Trading Duel", "Block Burst"]) expect(html).toContain(name);
    expect(html).toContain('href="/play/vanguard"');
    expect(html).not.toMatch(/Play now/);
  });

  it("carries the entries and Practice free for the desktop tiles", () => {
    const html = renderToStaticMarkup(<GameGrid />);
    expect(html.match(/class="cut cut-chip game-practice"/g)).toHaveLength(4);
    expect(html).toContain("tile-entry");
  });

  it("puts a How to play button on every desktop tile, outside the tile's link", () => {
    const html = renderToStaticMarkup(<GameGrid />);
    expect(html.match(/<button type="button" class="htp-tab game-how">/g)).toHaveLength(4);
    expect(html).toContain('How to play<span class="sr-only"> Vanguard</span>');
    expect(html).not.toMatch(/<a [^>]*game-tile[^>]*>(?:(?!<\/a>).)*htp-tab/s);
  });

  it("leaves no empty space beside the last of an odd number of Games", () => {
    const html = renderToStaticMarkup(<GameGrid />);
    const tiles = html.match(/class="game-cell( wide)?"/g)!;
    expect(tiles.filter((t) => t.includes("wide"))).toHaveLength(tiles.length % 2);
  });
});
