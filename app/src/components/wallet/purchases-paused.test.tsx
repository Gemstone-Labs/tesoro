import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PURCHASES_CLOSED } from "@/lib/chain/purchases-closed";

/** The pages that say whether Gemas are on sale, whole: each must ask the app's switch, whatever the chain says. */
const s = vi.hoisted(() => ({ paused: false }));
const config = { tournamentSecs: 604_800, sealGraceSecs: 3_600, latestTournament: 7n };
const wallet = { config, tournament: { n: 7n, start: 0, end: 9_999_999_999, sealGraceSecs: 3_600, pool: 0n }, account: { gemas: 20_000_000n, nextMatch: 0n, openMatches: 0 }, txp: 500n, usdo: 12_500_000n, usdc: 0n, away: { breakUntil: 0, selfExclusionUntil: 0 } };
vi.mock("@/lib/wallet/usePurchasesPaused", () => ({ usePurchasesPaused: () => s.paused }));
vi.mock("@/lib/account", () => ({ useAccount: () => ({ auth: { status: "signed-in", addresses: {} }, snapshot: null, wallet, readFailed: false, refresh: async () => {} }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("./CashOutSheet", () => ({ CashOutSheet: () => null }));
vi.mock("@/components/tournament/ClaimCards", () => ({ ClaimCards: () => null }));
vi.mock("@/lib/chain/client", () => ({ getChain: () => ({ base: {} }) }));
vi.mock("@/lib/tournament/useTournament", () => ({ useTournament: () => ({ data: { now: 1_000, setUp: true, current: null, past: [] }, error: false, retry: () => {} }), useServerNow: () => 1_000 }));

it.each([
  ["the Wallet", async () => (await import("@/app/(app)/wallet/page")).default],
  ["the Tournament page", async () => (await import("@/components/tournament/TournamentPage")).TournamentPage],
])("%s says that buying is paused while the switch is on, and only then", async (_, load) => {
  const Page = await load();
  s.paused = false;
  expect(renderToStaticMarkup(<Page />)).not.toContain(PURCHASES_CLOSED);
  s.paused = true;
  expect(renderToStaticMarkup(<Page />)).toContain(PURCHASES_CLOSED);
});
