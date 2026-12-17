import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { demoWallet } from "@/lib/chain/fixture";
import { NOT_SET_UP, UNAVAILABLE, UNREAD, WALLET_NOT_CREATED } from "@/lib/wallet/buying";
import WalletPage from "@/app/(app)/wallet/page";
import { TournamentPage } from "../tournament/TournamentPage";
import { BuyGemasSheet } from "./BuyGemasSheet";
import { CashOutSheet } from "./CashOutSheet";

const chain = vi.hoisted(() => ({ snapshot: null as unknown, error: null as string | null, publicSetUp: true, auth: "signed-in", walletFailed: false, retryWallet: vi.fn() }));
vi.mock("@/lib/chain/ChainDataProvider", () => ({ useChainData: () => chain }));
vi.mock("@/lib/auth/context", () => ({
  useAuth: () =>
    chain.walletFailed
      ? { status: "signed-in", signer: null, addresses: { solana: null }, retryWallet: chain.retryWallet }
      : { status: chain.auth, signer: chain.auth === "signed-in" ? {} : null, addresses: chain.auth === "signed-in" ? { solana: "Ana" } : {}, retryWallet: null },
}));
// Mainnet by default: USDC is real, so a short wallet is refused. The last test turns on the test network's free USDC.
const net = vi.hoisted(() => ({ free: false }));
vi.mock("@/lib/wallet/test-usdc", () => ({
  get FREE_TEST_USDC() {
    return net.free;
  },
  topUpForPurchase: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), useSearchParams: () => new URLSearchParams() }));
// The public Tournament read can be older than the Wallet read.
vi.mock("@/lib/tournament/useTournament", () => ({
  useTournament: () => ({ data: { setUp: chain.publicSetUp, current: null, past: [] }, error: false }),
  useServerNow: () => 1000,
}));

const render = () => ({
  page: renderToStaticMarkup(<WalletPage />),
  sheet: renderToStaticMarkup(<BuyGemasSheet open onClose={() => {}} intent={null} />),
  tournament: renderToStaticMarkup(<TournamentPage />),
});
const noTournamentYet = { ...demoWallet().config!, latestTournament: 0n };
const snapshot = (over: Parameters<typeof demoWallet>[0]) => ({
  accountKey: { toBase58: () => "Ana" }, matches: [], funded: [], wallet: demoWallet({ config: noTournamentYet, tournament: null, txp: 0n, ...over }),
});

it("uses the signed-in Wallet read through failure, pending setup and recovery", () => {
  chain.snapshot = snapshot({});
  const good = render();
  expect(good.page).toContain("$12.50");
  expect(good.sheet).toContain("Buy 10 Gemas for $10.00");
  expect(good.tournament).toContain("first Gemas purchase");

  chain.error = "Read failed";
  const failed = render();
  expect(failed.page).not.toContain("$12.50");
  expect(failed.sheet).not.toContain("Pay with USDO");
  expect(failed.tournament).not.toContain("first Gemas purchase");
  for (const html of Object.values(failed)) expect(html).toContain(UNREAD);

  chain.error = null;
  chain.snapshot = snapshot({ config: null, account: null, usdo: 0n, usdc: 0n });
  const pending = render();
  expect(pending.tournament).not.toContain("first Gemas purchase");
  for (const html of [pending.page, pending.sheet]) {
    expect(html).toContain(NOT_SET_UP);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
  }

  chain.snapshot = snapshot({ usdc: 2_000_000n, usdo: 0n });
  const fresh = render();
  expect(fresh.page).not.toContain("$12.50");
  expect(fresh.tournament).toContain("first Gemas purchase");
  expect(fresh.sheet).toContain("You have $2.00 USDC");
  expect(fresh.sheet).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
});

it("drops the first purchase promise as soon as the Wallet sees an active Tournament", () => {
  chain.error = null;
  chain.snapshot = snapshot({ config: { ...noTournamentYet, latestTournament: 8n }, tournament: { n: 8n, start: 0, end: 4_000_000_000, pool: 0n, sealGraceSecs: 3600 } });
  const active = render();
  expect(active.tournament).not.toContain("first Gemas purchase");
  expect(active.tournament).toContain("Tournament 8");
  expect(active.sheet).toContain("Buy 10 Gemas for $10.00");
});

it("believes a fresh Wallet that sees the Config over an older public answer that doesn't", () => {
  chain.error = null;
  chain.publicSetUp = false; // the public view is cached for 30 s
  chain.snapshot = snapshot({});
  const { tournament, sheet } = render();
  expect(sheet).toContain("Buy 10 Gemas for $10.00");
  expect(tournament).not.toContain("still being set up");
  expect(tournament).toContain("first Gemas purchase");
  chain.publicSetUp = true;
});

it("pauses purchases on the Tournament page too while Tournaments catch up", () => {
  chain.error = null;
  // Tournament 7 ended long ago: more open than one purchase carries.
  chain.snapshot = snapshot({ config: demoWallet().config, tournament: { n: 7n, start: 0, end: 1_000, pool: 0n, sealGraceSecs: 3600 } });
  const { tournament, sheet } = render();
  expect(tournament).toContain("Gema purchases are paused while we catch up on Tournaments.");
  expect(sheet).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
});

it("treats a latest Tournament that Config names but the read missed as a failed read, not the first Tournament", () => {
  chain.error = null;
  chain.snapshot = snapshot({ config: demoWallet().config });
  const { page, sheet, tournament } = render();
  for (const html of [page, sheet, tournament]) {
    expect(html).toContain(UNREAD);
    expect(html).not.toContain("first Gemas purchase");
  }
  expect(sheet).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
});

it("says the Wallet is unavailable, not loading, when this build has no sign-in", () => {
  chain.auth = "unconfigured";
  chain.snapshot = null;
  chain.error = null;
  const cash = renderToStaticMarkup(<CashOutSheet open onClose={() => {}} />);
  const { page, sheet } = render();
  for (const html of [page, sheet, cash]) {
    expect(html).toContain(UNAVAILABLE);
    expect(html).not.toContain("Reading your Wallet");
  }
  expect(page).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
  expect(sheet).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
  expect(cash).toMatch(/<button[^>]*disabled[^>]*>Cash out/);
  chain.auth = "signed-in";
});

it("when creating the Account's wallet failed: Wallet, Buy Gemas, Cash out and the Tournament page say so with Try again, not loading", () => {
  chain.walletFailed = true;
  chain.snapshot = null;
  chain.error = null;
  chain.publicSetUp = true;
  const cash = renderToStaticMarkup(<CashOutSheet open onClose={() => {}} />);
  const { page, sheet, tournament } = render();
  for (const html of [page, sheet, cash, tournament]) {
    expect(html).toContain(WALLET_NOT_CREATED);
    expect(html).toContain("Try again");
    expect(html).not.toContain("Reading your Wallet");
    expect(html).not.toContain("first Gemas purchase");
  }
  chain.walletFailed = false;
});

it("on the test network a wallet short of USDC can still buy: the sheet says the difference is added free", () => {
  net.free = true;
  chain.error = null;
  chain.snapshot = snapshot({ usdc: 2_000_000n, usdo: 0n });
  const { sheet } = render();
  expect(sheet).not.toContain("You have $2.00 USDC");
  expect(sheet).toContain("we add the $8.00 you need when you buy");
  expect(sheet).toMatch(/<button type="submit"(?![^>]*disabled)[^>]*>Buy 10 Gemas for \$10.00/);
  net.free = false;
});
