import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { demoWallet } from "@/lib/chain/fixture";
import { NOT_SET_UP, UNREAD } from "@/lib/wallet/buying";
import WalletPage from "@/app/(app)/wallet/page";
import { TournamentPage } from "../tournament/TournamentPage";
import { BuyGemasSheet } from "./BuyGemasSheet";

const chain = vi.hoisted(() => ({ snapshot: null as unknown, error: null as string | null, publicSetUp: true }));
vi.mock("@/lib/chain/ChainDataProvider", () => ({ useChainData: () => chain }));
vi.mock("@/lib/auth/context", () => ({ useAuth: () => ({ status: "signed-in", signer: {}, addresses: { solana: "Ana" } }) }));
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
const snapshot = (over: Parameters<typeof demoWallet>[0]) => ({
  accountKey: { toBase58: () => "Ana" }, matches: [], funded: [], wallet: demoWallet({ tournament: null, txp: 0n, ...over }),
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
  chain.snapshot = snapshot({ tournament: { n: 8n, start: 0, end: 4_000_000_000, pool: 0n, sealGraceSecs: 3600 } });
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

it("names the Tournaments a purchase opens on the Tournament page too", () => {
  chain.error = null;
  chain.snapshot = snapshot({ tournament: { n: 7n, start: 0, end: 1_000, pool: 0n, sealGraceSecs: 3600 } });
  const { tournament } = render();
  expect(tournament).toMatch(/Tournaments 8 to \d+ ended with no purchases|more than one purchase can open/);
});
