// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ merge: "idle", mounts: 0 }));
vi.mock("@/lib/account", () => ({ useAccount: () => ({ snapshot: null, auth: {} }) }));
vi.mock("@/lib/chain/client", () => ({ getChain: () => ({ core: { account: { matchState: { fetchNullable: async () => ({ inner: { game: new Uint8Array(32) } }) } } } }) }));
vi.mock("@/lib/chain/read", () => ({ gameOf: () => "holdem", fetchClosedMatch: async () => null }));
vi.mock("@/lib/chain/entered-hint", () => ({ enteredHint: () => ({ game: "holdem" }) }));
vi.mock("@/lib/chain/useQueueMerge", () => ({ useQueueMerge: () => ({ phase: s.merge, error: null }) }));
vi.mock("@/games/fx", () => ({ Arena: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/games/holdem/HoldemMatchView", () => ({
  HoldemMatchView: () => {
    useEffect(() => void s.mounts++, []);
    return <i>holdem</i>;
  },
}));
vi.mock("@/games/trading-duel/TradingDuelMatchView", () => ({ TradingDuelMatchView: () => null }));
vi.mock("@/games/vanguard/VanguardMatchView", () => ({ VanguardMatchView: () => null }));
vi.mock("./MatchView", () => ({ MatchView: () => null }));
vi.mock("./MatchStage", () => ({ MatchStageLoading: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("says above the Game's page that Solana is not answering, and leaves the page itself as it is", async () => {
  const { MatchRoute } = await import("./MatchRoute");
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = () => act(async () => root.render(<MatchRoute matchId="So11111111111111111111111111111111111111112-1" />));
  await show();
  expect(host.textContent).toBe("holdem");
  s.merge = "unread";
  await show();
  expect(host.textContent).toBe("Solana isn’t answering right now. Your Match stays as it is, and we keep trying.holdem");
  s.merge = "idle";
  await show();
  expect(host.textContent).toBe("holdem");
  expect(s.mounts).toBe(1);
  await act(async () => root.unmount());
});
