import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TournamentView } from "@/lib/tournament/view";

const USDO = 1_000_000n;
const plan = { grand: String(42_500n * USDO), bigEach: String(4_250n * USDO), bigCount: 10, smallPrize: String(100n * USDO), smallCount: 850, remainder: "0" };
const view: TournamentView = {
  now: 1_000,
  setUp: true,
  current: { n: 8, stage: "running", start: 0, end: 1_000 + 2 * 86_400 + 3_600, sealFrom: 0, reviewUntil: 0, claimUntil: 0, totalTxp: "10000000", pool: String(150_000n * USDO), rollover: String(20_000n * USDO), promised: String(170_000n * USDO), carried: String(5n * USDO), plan, maxPayoutPerTxp: "19000" },
  past: [
    {
      n: 7, stage: "drawn", end: 0, drawnAt: 500, claimUntil: 900_000, totalTxp: "10000000", randomness: "ab".repeat(32), from: "orao", oraoRequest: "11111111111111111111111111111111", plan,
      prizes: [
        { kind: "grand", index: 0, arg: 0, number: 0, amount: plan.grand, point: "4999999", account: "AnaAccount1111111111111111111111111111111111", state: "to-claim", signature: null },
        { kind: "small", index: 0, arg: 0, number: 11, amount: plan.smallPrize, point: "123", account: "BenAccount1111111111111111111111111111111111", state: "paid", signature: "sigBen" },
      ],
    },
  ],
};
const state = vi.hoisted(() => ({ me: null as string | null, data: null as TournamentView | null, error: false }));
vi.mock("@/lib/tournament/useTournament", () => ({ useTournament: () => ({ data: state.data, error: state.error, retry: () => {} }), useServerNow: () => 1_000 }));
vi.mock("@/lib/chain/client", () => ({ getChain: () => ({ base: {} }) }));
vi.mock("@/components/account/Player", () => ({ PlayerAvatar: () => <i />, PlayerName: ({ account }: { account: string }) => <span>{account}</span> }));
vi.mock("@/components/account/AccountLink", () => ({ AccountLink: ({ children }: { children: unknown }) => children }));
vi.mock("@/lib/account", () => ({
  useAccount: () => (state.me ? { auth: { status: "signed-in", addresses: {} }, snapshot: { accountKey: { toBase58: () => state.me } }, wallet: { tournament: { n: 8n }, txp: 500n } } : { auth: { status: "signed-out", addresses: {} }, snapshot: null, wallet: null }),
}));
const { TournamentPage } = await import("./TournamentPage");

describe("Tournament page", () => {
  beforeEach(() => {
    state.me = null;
    state.data = view;
    state.error = false;
  });

  it("leads with the prizes and the countdown, and keeps the Pool and what carries in How the draw works", () => {
    const html = renderToStaticMarkup(<TournamentPage />);
    expect(html).toMatch(/<h1[^>]*>Tournament 8<\/h1>/);
    expect(html).toContain("$170,000");
    expect(html).toContain("in prizes");
    expect(html).toContain("Ends in");
    expect(html).toContain("2d 01h 00m");
    expect(html).toContain("850 prizes");
    const how = html.slice(html.indexOf("How the draw works"));
    for (const fig of ["$150,000", "$20,000", "$5", "10,000,000"]) expect(how).toContain(fig);
    expect(html).toContain("Sign in to see your TXP and your estimated chances.");
    expect(html).toMatch(/href="\/play"[^>]*>Play for TXP/);
  });

  it("before anyone has TXP: what waits in the Pool and what starts the prizes, never $0 in prizes", () => {
    const noPlan = { grand: "0", bigEach: "0", bigCount: 0, smallPrize: "25000000", smallCount: 0, remainder: "0" };
    const fresh = { ...view.current!, totalTxp: "0", pool: "0", rollover: "474812500", promised: "0", carried: "474812500", plan: noPlan };
    state.data = { ...view, current: fresh };
    const html = renderToStaticMarkup(<TournamentPage />);
    expect(html).toContain("$474</b>");
    expect(html).toContain("waiting in the Pool");
    expect(html).toContain("The first public win starts this Tournament’s prizes.");
    expect(html).toContain("Prizes grow with every public win, up to what the Pool holds.");
    expect(html).not.toContain("in prizes<");
    state.data = { ...view, current: { ...fresh, rollover: "0", carried: "0" } };
    const empty = renderToStaticMarkup(<TournamentPage />);
    expect(empty).toContain("in prizes<");
    expect(empty).not.toContain("waiting in the Pool");
  });

  it("gives a signed-in Player their TXP and estimated chances, labelled as estimates, and says what a loss adds", () => {
    state.me = "Someone";
    const html = renderToStaticMarkup(<TournamentPage />);
    expect(html).toContain("500 TXP");
    expect(html).toContain("Grand prize chance");
    expect(html).toContain("1 in 20,000");
    expect(html).toContain("Chances are estimates");
    expect(html).toContain("most prizes are $100");
    expect(html).toContain("A loss adds no TXP.");
  });

  it("offers no Match for TXP once the Tournament has ended", () => {
    state.data = { ...view, current: { ...view.current!, stage: "sealed", reviewUntil: 2_000 } };
    expect(renderToStaticMarkup(<TournamentPage />)).not.toContain("Play for TXP");
  });

  it("says what Ben won last time and that it is paid", () => {
    state.me = "BenAccount1111111111111111111111111111111111";
    const html = renderToStaticMarkup(<TournamentPage />);
    expect(html).toMatch(/You won <b[^>]*>\$100<\/b>/);
    expect(html).toContain("Tournament 7 · 1 prize, paid");
    expect(html).toContain("All winners");
  });

  it("offers Ana her claim, and never calls an unclaimed prize paid", () => {
    state.me = "AnaAccount1111111111111111111111111111111111";
    const html = renderToStaticMarkup(<TournamentPage />);
    expect(html).toContain("You won the grand prize of Tournament 7: $42,500.");
    expect(html).toContain('href="/tournament/claim?n=7&amp;prize=0"');
    expect(html).toContain("Tournament 7 · 1 prize to claim");
    expect(html).not.toMatch(/ORAO|VRF|MagicBlock/);
  });

  it("tells a visitor how many prizes were drawn", () => {
    expect(renderToStaticMarkup(<TournamentPage />)).toContain("2 prizes drawn");
  });
});

describe("Winners of a Tournament", () => {
  const list = async (me: string | null) => {
    const { WinnersList } = await import("./WinnersSheet");
    return renderToStaticMarkup(<WinnersList prizes={view.past[0].prizes} me={me} />);
  };

  it("keeps each prize's drawn point, state and payout transaction, one row per Player", async () => {
    const html = await list("AnaAccount1111111111111111111111111111111111");
    expect(html.match(/<details/g)).toHaveLength(2);
    expect(html).toContain("4,999,999");
    expect(html).toContain('href="https://explorer.solana.com/tx/sigBen?cluster=devnet"');
    expect(html).toContain("Waiting for its claim");
    expect(html).toContain(">You<");
  });
});

it("identifies each outstanding grand prize card and waits for ID status before offering a check", async () => {
  state.me = view.past[0].prizes[0].account;
  const { ClaimScreen } = await import("./ClaimScreen");
  view.past.push({ ...view.past[0], n: 17 });
  try {
    const html = renderToStaticMarkup(<ClaimScreen />);
    expect(html).toContain('data-prize="7:0"');
    expect(html).toContain('data-prize="17:0"');
    expect(html).not.toContain("Start the ID check");
  } finally {
    view.past.pop();
    state.me = null;
  }
});

describe("Tournament page, by whether Gemas can be bought", () => {
  beforeEach(() => {
    state.me = null;
    state.error = false;
  });

  it("before setup: says setup is pending and promises no Tournament from a purchase", () => {
    state.data = { now: 1_000, setUp: false, current: null, past: [] };
    const html = renderToStaticMarkup(<TournamentPage />);
    expect(html).toContain("This network is still being set up. Tournaments begin once Gemas go on sale.");
    expect(html).not.toContain("opens with the first Gemas purchase");
  });

  it("set up with no Tournament yet: the first Gemas purchase opens it", () => {
    state.data = { now: 1_000, setUp: true, current: null, past: [] };
    expect(renderToStaticMarkup(<TournamentPage />)).toContain("The first Tournament opens with the first Gemas purchase.");
  });

  it("while loading: says so and shows no Tournament", () => {
    state.data = null;
    const html = renderToStaticMarkup(<TournamentPage />);
    expect(html).toContain("Loading the Tournament…");
    expect(html).not.toContain("Gemas purchase");
  });

  it("drops a previous purchase promise on a failed refresh", () => {
    state.data = { now: 1_000, setUp: true, current: null, past: [] };
    state.error = true;
    const html = renderToStaticMarkup(<TournamentPage />);
    expect(html).not.toContain("Gemas purchase");
    expect(html).toContain("Try again");
  });

  it("when the read failed: says so with Try again", () => {
    state.data = null;
    state.error = true;
    const html = renderToStaticMarkup(<TournamentPage />);
    expect(html).toContain("The Tournament couldn’t be loaded.");
    expect(html).toMatch(/<button[^>]*>Try again/);
    expect(html).not.toContain("still being set up");
  });
});
