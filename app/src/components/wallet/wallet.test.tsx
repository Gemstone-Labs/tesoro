import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WalletState } from "@/lib/chain/core/state";
import { Keypair } from "@solana/web3.js";
import { buyPlan, cashOutPlan, usdoField } from "@/lib/wallet/plan";
import { BuyGemasView, type BuyViewProps } from "./BuyGemasSheet";
import { CashOutView, type CashOutViewProps } from "./CashOutSheet";
import { CASH_OUT_REASON, WalletScreen } from "./WalletScreen";

const k = () => Keypair.generate().publicKey;
const M = 1_000_000n;
const config = { usdcMint: k(), usdoMint: k(), reserve: k(), feeAccount: k(), purchaseFeeBps: 1_500, cashoutFeeBps: 500, tournamentSecs: 604_800, sealGraceSecs: 3_600, latestTournament: 7n };
const wallet = (over: Partial<WalletState> = {}): WalletState => ({
  config,
  tournament: { n: 7n, start: 1_799_395_200, end: 1_800_000_000, sealGraceSecs: 3_600, pool: 1_234_500_000n },
  account: { gemas: 20n * M, nextMatch: 0n, openMatches: 0 },
  txp: 500n,
  usdo: 12_500_000n,
  usdc: 40n * M,
  ...over,
});
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

const buyProps = (gemas: bigint, over: Partial<BuyViewProps> = {}): BuyViewProps => ({
  step: "form",
  gemasText: String(gemas),
  onGemasText: () => {},
  payWith: "usdc",
  onPayWith: () => {},
  hasUsdo: false,
  plan: buyPlan(config, { usdc: 40n * M, usdo: 0n }, { gemas, payWith: "usdc" }),
  error: null,
  bought: 0n,
  canSign: true,
  back: null,
  onSubmit: () => {},
  onRetry: () => {},
  onClose: () => {},
  ...over,
});

describe("Buy Gemas sheet", () => {
  it("shows the fee, what goes to the Pool and what the Player gets, for 10 and 20 Gemas", () => {
    const ten = text(renderToStaticMarkup(<BuyGemasView {...buyProps(10n)} />));
    expect(ten).toContain("Purchase Fee 15% $1.50");
    expect(ten).toContain("Goes to this Tournament’s Pool $8.50");
    expect(ten).toContain("You get 10 Gemas");
    const twenty = text(renderToStaticMarkup(<BuyGemasView {...buyProps(20n)} />));
    expect(twenty).toContain("Purchase Fee 15% $3.00");
    expect(twenty).toContain("Goes to this Tournament’s Pool $17.00");
  });

  it("offers USDO only to a Player who has some", () => {
    expect(renderToStaticMarkup(<BuyGemasView {...buyProps(10n)} />)).not.toContain("Pay with USDO");
    expect(renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { hasUsdo: true })} />)).toContain("Pay with USDO");
  });

  it("says plainly when there is not enough USDC, and turns the button off", () => {
    const plan = buyPlan(config, { usdc: 4n * M, usdo: 0n }, { gemas: 10n, payWith: "usdc" });
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { plan })} />);
    expect(text(html)).toContain("You have $4.00 USDC and this needs $10.00");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
  });

  it("shows the Gemas that arrived when it is done", () => {
    expect(text(renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { step: "done", bought: 10n })} />))).toContain("+10 Gemas");
  });
});

const cashProps = (amount: bigint, usdo: bigint, over: Partial<CashOutViewProps> = {}): CashOutViewProps => ({
  step: "form",
  amountText: usdoField(amount),
  onAmountText: () => {},
  onAll: () => {},
  usdo,
  feeBps: 500,
  plan: cashOutPlan(config, amount, usdo),
  error: null,
  received: 0n,
  canSign: true,
  onSubmit: () => {},
  onRetry: () => {},
  onClose: () => {},
  ...over,
});

describe("Cash out sheet", () => {
  it("shows the fee and the USDC received for 100 USDO", () => {
    const t = text(renderToStaticMarkup(<CashOutView {...cashProps(100n * M, 100n * M)} />));
    expect(t).toContain("Cash-out Fee 5% $5.00");
    expect(t).toContain("You receive $95.00 USDC");
  });

  it("is off under 1 USDO, with the reason", () => {
    const html = renderToStaticMarkup(<CashOutView {...cashProps(500_000n, 500_000n)} />);
    expect(text(html)).toContain("You can cash out 1 USDO or more.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Cash out/);
  });
});

describe("Wallet screen", () => {
  it("shows Gemas, USDO, this Tournament's TXP and the Pool", () => {
    const t = text(renderToStaticMarkup(<WalletScreen wallet={wallet()} onBuy={vi.fn()} onCashOut={vi.fn()} />));
    expect(t).toContain("20");
    expect(t).toContain("$12.50");
    expect(t).toContain("Your TXP, Tournament 7");
    expect(t).toContain("500");
    expect(t).toContain("$1,234.50");
    expect(t).toMatch(/Tournament 7 ends/);
  });

  it("turns Cash out off under 1 USDO and says why", () => {
    const html = renderToStaticMarkup(<WalletScreen wallet={wallet({ usdo: 999_999n })} onBuy={vi.fn()} onCashOut={vi.fn()} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Cash out/);
    expect(text(html)).toContain(CASH_OUT_REASON);
  });

  it("keeps Cash out on from 1 USDO", () => {
    const html = renderToStaticMarkup(<WalletScreen wallet={wallet({ usdo: M })} onBuy={vi.fn()} onCashOut={vi.fn()} />);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Cash out/);
  });
});
