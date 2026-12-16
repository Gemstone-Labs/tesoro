import { tournamentPda } from "@/lib/chain/core/pdas";
import { describe, expect, it, vi } from "vitest";
import { reviewTournaments } from "./review";

const scan = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@solana/web3.js", async (original) => ({
  ...await original<typeof import("@solana/web3.js")>(),
  Connection: class { getProgramAccounts = scan; },
}));
vi.mock("@/lib/chain/core/tournament-state", async (original) => ({
  ...await original<typeof import("@/lib/chain/core/tournament-state")>(),
  decodeTournamentState: (_: unknown, data: unknown) => data,
}));
import { reviewWindows } from "./load";

describe("Tournament discovery", () => {
  it("includes a day-long review even after several hourly rounds have opened", async () => {
    scan.mockReturnValue([1n, 3n, 2n, 4n].map(n => ({ pubkey: tournamentPda(n === 4n ? 5n : n), account: { data: {
      n, stage: n === 3n ? "running" : "sealed", sealedAt: Number(n) * 3600, rules: { reviewSecs: 86400 },
    } } })));
    const rows = reviewTournaments(10800, await reviewWindows());
    expect(rows.map(t => t.number)).toEqual([3, 2, 1]);
    expect(rows[2]).toEqual({ number: 1, phase: "review", windowEnds: 90000 });
  });
});
