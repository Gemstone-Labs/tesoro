import { beforeEach, expect, it, vi } from "vitest";

const chain = vi.hoisted(() => ({ latest: 7n, tournaments: [] as unknown[] }));
vi.mock("@/lib/chain/core/state", () => ({
  readCore: async () => ({ config: { latestTournament: chain.latest }, tournament: { n: chain.latest } }),
}));
vi.mock("@/lib/chain/core/tournament-state", async (orig) => ({
  ...(await orig<typeof import("@/lib/chain/core/tournament-state")>()),
  readTournaments: async () => chain.tournaments,
}));
vi.mock("../history/configured-rpc", () => ({ configuredRpc: async () => null }));

beforeEach(() => vi.resetModules());

it("fails the public read, never 'no Tournament yet', when Config names a Tournament the read missed", async () => {
  chain.latest = 7n;
  chain.tournaments = [null, null, null, null, null, null, null];
  const { getTournamentView } = await import("./view");
  await expect(getTournamentView()).rejects.toThrow(/Tournament 7/);
});

it("still answers 'no Tournament yet' before the first one opens", async () => {
  chain.latest = 0n;
  chain.tournaments = [];
  const { getTournamentView } = await import("./view");
  await expect(getTournamentView()).resolves.toMatchObject({ setUp: true, current: null, past: [] });
});
