import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Passport } from "@/server/history/reads";
import { Loaded } from "./PassportView";

vi.mock("@/components/account/Player", () => ({ PlayerAvatar: () => <i />, PlayerName: ({ account }: { account: string }) => <b>{account === "BEN" ? "Ben" : "Ana"}</b> }));

const EMPTY: Passport = { account: "ANA", played: 0, won: 0, lost: 0, draw: 0, refunded: 0, games: [], firstWin: null, recent: [] };
const text = (p: Passport) => renderToStaticMarkup(<Loaded address="ANA" passport={p} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("Passport", () => {
  it("says how to start a record when the Player has no settled Match", () => {
    expect(text(EMPTY)).toContain("No Matches yet");
    expect(text(EMPTY)).not.toContain("First win");
  });

  it("shows a settled win with its opponent, Game and result, and the first-win achievement", () => {
    const at = Date.now() - 3600_000;
    const t = text({
      ...EMPTY, played: 1, won: 1,
      games: [{ game: "block-puzzle", played: 1, won: 1, lost: 0, draw: 0, refunded: 0 }],
      firstWin: { id: "op-1", game: "block-puzzle", opp: "BEN", at },
      recent: [{ id: "op-1", game: "block-puzzle", result: "won", opp: "BEN", at }],
    });
    expect(t).toContain("First win in Block Burst against Ben");
    expect(t).toContain("Won · Block Burst");
    expect(t).toContain("vs Ben");
  });

  it("shows a refund as refunded, not as a loss", () => {
    const t = text({ ...EMPTY, refunded: 1, games: [{ game: "holdem", played: 0, won: 0, lost: 0, draw: 0, refunded: 1 }], recent: [{ id: "op-2", game: "holdem", result: "refunded", opp: "BEN", at: Date.now() }] });
    expect(t).toContain("Refunded · ");
    expect(t).toContain("0 won · 0 lost · 1 refunded");
  });
});
