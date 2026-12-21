import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RecentMatches } from "./RecentMatches";
import type { PlayedRow } from "@/lib/chain/player-account";

vi.mock("next/image", () => ({ default: () => <span /> }));

const NOW = 1_000_000_000;
const row = (id: string, over: Partial<PlayedRow>): PlayedRow => ({ id, game: "block-puzzle", role: "player", result: "won", entry: 5, delta: -5, txp: 500, at: NOW - 60, opp: "x", backing: null, ...over }) as PlayedRow;
const text = (rows: PlayedRow[]) => renderToStaticMarkup(<RecentMatches now={NOW * 1000} rows={rows.map((r) => ({ ...r, at: r.at * 1000 }))} />).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

describe("Recent Matches rows", () => {
  it("say the entry and what came of it: TXP for a public win, Gemas for a private one, no TXP for a loss", () => {
    expect(text([row("a", {})])).toContain("|Won · Entry 5 · 1m|+500 TXP|");
    expect(text([row("b", { result: "lost", entry: 1, delta: -1, txp: 0 })])).toContain("|Lost · Entry 1 · 1m|No TXP|");
    expect(text([row("c", { entry: 10, delta: 10, txp: 0 })])).toContain("|Won · Entry 10 · 1m|+10 Gemas|");
  });
  it("say an entry that came back came back", () => {
    expect(text([row("d", { result: "draw", delta: 0, txp: 0 })])).toContain("|Draw · Entry 5 · 1m|Entry returned|");
  });
});
