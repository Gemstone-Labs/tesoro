import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { TournamentView } from "@/lib/tournament/view";

const USDO = 1_000_000n;
const plan = { grand: String(500n * USDO), bigEach: String(50n * USDO), bigCount: 1, smallPrize: String(1n * USDO), smallCount: 10, remainder: "0" };
const ANA = "AnaAccount1111111111111111111111111111111111";
const view: TournamentView = {
  now: 1_000,
  setUp: true,
  current: null,
  past: [
    {
      n: 7, stage: "drawn", end: 0, drawnAt: 500, claimUntil: 900_000, totalTxp: "100", randomness: "ab".repeat(32), from: "orao", oraoRequest: "11111111111111111111111111111111", plan,
      prizes: [{ kind: "grand", index: 0, arg: 0, number: 0, amount: plan.grand, point: "4", account: ANA, state: "to-claim", signature: null }],
    },
  ],
};
vi.mock("@/lib/tournament/useTournament", () => ({ useTournament: () => ({ data: view, retry: () => {} }) }));
vi.mock("@/lib/tournament/claim-client", () => ({ claimBigPrize: vi.fn(), idCheckStatus: vi.fn(), startIdCheck: vi.fn() }));
vi.mock("@/lib/account", () => ({
  useAccount: () => ({ auth: { status: "signed-in", addresses: { solana: "AnaWallet" }, signer: {} }, snapshot: { accountKey: { toBase58: () => ANA } }, refresh: () => {} }),
}));
const { ClaimScreen } = await import("./ClaimScreen");

const claimButton = (html: string) => /<button[^>]*>Claim \$500[^<]*<\/button>/.exec(html)?.[0] ?? "";

describe("Claim screen", () => {
  it("on the test network the winner claims straight away: no ID check step", () => {
    const html = renderToStaticMarkup(<ClaimScreen idCheck={false} />);
    expect(html).not.toContain("ID check");
    expect(claimButton(html)).not.toContain("disabled");
  });

  it("on mainnet the claim waits for the ID check", () => {
    const html = renderToStaticMarkup(<ClaimScreen idCheck />);
    expect(html).toContain("quick ID check");
    expect(claimButton(html)).toContain("disabled");
  });
});
