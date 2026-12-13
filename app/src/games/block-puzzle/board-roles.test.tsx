import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BlockPuzzleGame } from "./BlockPuzzleGame";

describe("Block Burst board for assistive tech", () => {
  it("is a grid of 8 rows, each holding 8 cells", () => {
    const html = renderToStaticMarkup(<BlockPuzzleGame />);
    const grid = html.slice(html.indexOf('role="grid"'), html.indexOf('class="bp-ready-grid"'));
    const roles = [...grid.matchAll(/role="(row|gridcell)"/g)].map((m) => m[1]);
    const row = ["row", ...Array<string>(8).fill("gridcell")];
    expect(roles).toEqual(Array.from({ length: 8 }, () => row).flat());
  });
});
