import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WalletState } from "@/lib/chain/core/state";
import { Keypair } from "@solana/web3.js";
import { buyPlan, cashOutPlan, usdoField } from "@/lib/wallet/plan";
import { BuyGemasView, type BuyViewProps } from "./BuyGemasSheet";
import { CashOutView, type CashOutViewProps } from "./CashOutSheet";
import { CASH_OUT_REASON, WalletScreen } from "./WalletScreen";
import { buyingOf, NOT_SENT, NOT_SET_UP, UNREAD, walletRead, whilePaused } from "@/lib/wallet/buying";
import { PURCHASES_CLOSED } from "@/lib/chain/purchases-closed";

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
  away: { breakUntil: 0, selfExclusionUntil: 0 },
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
  buying: { kind: "open", n: 7n, end: 1_800_000_000 },
  back: null,
  onSubmit: () => {},
  onRetry: () => {},
  onReload: () => {},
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

  it("says before the button that Gemas can't be cashed out and when Tesoro takes its fee", () => {
    const html = text(renderToStaticMarkup(<BuyGemasView {...buyProps(10n)} />));
    const terms = html.indexOf("Gemas are for playing: you can’t sell them or cash them out. Tesoro takes a fee when you buy Gemas, not when you play.");
    expect(terms).toBeGreaterThan(-1);
    expect(terms).toBeLessThan(html.indexOf("Buy 10 Gemas for"));
  });

  it("offers Cash only to a Player who has some", () => {
    expect(renderToStaticMarkup(<BuyGemasView {...buyProps(10n)} />)).not.toContain("Pay with Cash");
    expect(renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { hasUsdo: true })} />)).toContain("Pay with Cash");
  });

  it("says plainly when there is not enough USDC, and turns the button off", () => {
    const plan = buyPlan(config, { usdc: 4n * M, usdo: 0n }, { gemas: 10n, payWith: "usdc" });
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { plan })} />);
    expect(text(html)).toContain("You have $4.00 USDC and this needs $10.00");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
  });

  it("before setup: says setup is pending and keeps the button off", () => {
    const plan = buyPlan(null, { usdc: 40n * M, usdo: 0n }, { gemas: 10n, payWith: "usdc" });
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { plan, buying: { kind: "not-set-up" } })} />);
    expect(text(html)).toContain("Setup is still in progress. You can’t buy Gemas or cash out yet.");
    expect(html).not.toContain("Gemas to buy");
    expect(html).not.toContain("starts a new Tournament");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
  });

  it("while the Wallet is loading: says so, keeps the button off and does not claim the network is not set up", () => {
    const plan = buyPlan(null, { usdc: 0n, usdo: 0n }, { gemas: 10n, payWith: "usdc" });
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { plan, buying: { kind: "loading" } })} />);
    expect(text(html)).toContain("Reading your Wallet…");
    expect(text(html)).not.toContain(NOT_SET_UP);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
  });

  it("when the Wallet couldn't be read: says so with Try again and keeps the button off", () => {
    const plan = buyPlan(null, { usdc: 0n, usdo: 0n }, { gemas: 10n, payWith: "usdc" });
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { plan, buying: { kind: "unread" } })} />);
    expect(text(html)).toContain(UNREAD);
    expect(html).toMatch(/<button[^>]*>Try again/);
    expect(text(html)).not.toContain(NOT_SET_UP);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
  });

  it("drops the old payment options on failure and checks the new balance on recovery", () => {
    const stale = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { hasUsdo: true, buying: { kind: "unread" } })} />);
    expect(stale).not.toContain("Pay with Cash");
    expect(stale).not.toContain("You pay");
    expect(stale).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
    const plan = buyPlan(config, { usdc: 2n * M, usdo: 0n }, { gemas: 10n, payWith: "usdc" });
    const fresh = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { plan })} />);
    expect(text(fresh)).toContain("You have $2.00 USDC");
    expect(fresh).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
  });

  it("set up with no Tournament running: the purchase is on and starts one", () => {
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { buying: { kind: "opens-next", ended: null, opens: [1n] } })} />);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Buy/);
    expect(text(html)).toContain("This purchase starts a new Tournament.");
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
  read: "ok",
  onReload: () => {},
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
    expect(text(html)).toContain("You can cash out $1.00 or more.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Cash out/);
  });
});

describe("Wallet screen", () => {
  it("shows Gemas for playing, Cash to take out and one line to the Tournament, and leaves the Pool to its page", () => {
    const html = renderToStaticMarkup(<WalletScreen wallet={wallet()} buying={{ kind: "open", n: 7n, end: 1_800_000_000 }} onBuy={vi.fn()} onCashOut={vi.fn()} />);
    const t = text(html);
    expect(t).toMatch(/Gemas 20 For playing Matches Buy Gemas/);
    expect(t).toMatch(/Cash \$12\.50 From prizes\. Paid out as USDC\. Cash out/);
    expect(html).toMatch(/<a[^>]*href="\/tournament"[^>]*>/);
    expect(t).toMatch(/Tournament 7 500 TXP/);
    expect(t).not.toContain("USDO");
    expect(t).not.toContain("Pool");
    expect(t).not.toContain("$1,234.50");
  });

  it("turns Cash out off under 1 USDO and says why", () => {
    const html = renderToStaticMarkup(<WalletScreen wallet={wallet({ usdo: 999_999n })} buying={{ kind: "open", n: 7n, end: 1_800_000_000 }} onBuy={vi.fn()} onCashOut={vi.fn()} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Cash out/);
    expect(text(html)).toContain(CASH_OUT_REASON);
  });

  it("keeps Cash out on from 1 USDO", () => {
    const html = renderToStaticMarkup(<WalletScreen wallet={wallet({ usdo: M })} buying={{ kind: "open", n: 7n, end: 1_800_000_000 }} onBuy={vi.fn()} onCashOut={vi.fn()} />);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Cash out/);
  });
});

describe("Wallet screen, when more Tournaments are due than one purchase opens", () => {
  it("turns Buy Gemas off and says why, but still lets the Player cash out", () => {
    const html = renderToStaticMarkup(<WalletScreen wallet={wallet()} buying={{ kind: "behind", missed: 4 }} onBuy={vi.fn()} onCashOut={vi.fn()} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Cash out/);
    expect(text(html)).toContain("Gema purchases are paused while we catch up on Tournaments.");
  });

  it("names every Tournament the next purchase opens", () => {
    const html = renderToStaticMarkup(<WalletScreen wallet={wallet()} buying={{ kind: "opens-next", ended: 7n, opens: [8n, 9n, 10n] }} onBuy={vi.fn()} onCashOut={vi.fn()} />);
    expect(text(html)).toContain("Tournaments 8 to 9 ended with no purchases. The next purchase opens them and starts Tournament 10.");
  });
});

describe("Buy Gemas sheet, when more Tournaments are due than one purchase opens", () => {
  it("keeps the button off and says why", () => {
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { buying: { kind: "behind", missed: 4 } })} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
    expect(text(html)).toContain("Gema purchases are paused while we catch up on Tournaments.");
  });
});

describe("Wallet screen, by whether Gemas can be bought", () => {
  const NOW = 1_799_900_000;
  const screen = (w: WalletState | null, failed = false) => renderToStaticMarkup(<WalletScreen wallet={w} buying={buyingOf(walletRead(w), { failed, now: NOW })} onRetry={vi.fn()} onBuy={vi.fn()} onCashOut={vi.fn()} />);
  const buyOff = /<button[^>]*disabled[^>]*>Buy Gemas/;
  const notSetUp = wallet({ config: null, tournament: null, account: null, txp: 0n, usdo: 0n, usdc: 0n });

  it("before setup: says setup is pending, turns Buy Gemas off and promises no Tournament", () => {
    const html = screen(notSetUp);
    expect(text(html)).toContain(NOT_SET_UP);
    expect(html).toMatch(buyOff);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Cash out/);
    expect(text(html)).not.toContain("starts with the next purchase");
    // USDO cannot be read without Config: no $0.00 stands in for them.
    expect(text(html)).not.toContain("$0.00");
    expect(text(html)).not.toContain(CASH_OUT_REASON);
    expect(text(html)).not.toContain("TXP");
  });

  it("while loading: Buy Gemas is off and no figure is shown", () => {
    const html = screen(null);
    expect(text(html)).toContain("Reading your Wallet…");
    expect(html).toMatch(buyOff);
    expect(text(html)).not.toContain("$0.00");
    expect(text(html)).not.toContain(NOT_SET_UP);
  });

  it("when the read failed: says so with Try again, Buy Gemas off and no balances", () => {
    const html = screen(null, true);
    expect(text(html)).toContain(UNREAD);
    expect(html).toMatch(/<button[^>]*>Try again/);
    expect(html).toMatch(buyOff);
    expect(text(html)).not.toContain("$0.00");
    expect(text(html)).not.toContain(NOT_SET_UP);
  });

  it("when a read fails after a good one: the earlier balances go and Buy Gemas is off until a read succeeds", () => {
    const html = screen(wallet(), true);
    expect(text(html)).toContain(UNREAD);
    expect(html).toMatch(buyOff);
    expect(text(html)).not.toContain("$12.50");
    expect(text(html)).not.toContain("Tournament 7");
    expect(screen(wallet(), false)).not.toMatch(buyOff);
  });

  it("set up with no Tournament yet: Buy Gemas is on and the next purchase starts one", () => {
    const html = screen(wallet({ config: { ...config, latestTournament: 0n }, tournament: null, txp: 0n }));
    expect(html).not.toMatch(buyOff);
    expect(text(html)).toContain("A Tournament starts with the next purchase.");
  });

  it("when Config names Tournament 7 but the read missed it: a failed read with Try again, never the first Tournament", () => {
    const html = screen(wallet({ tournament: null, txp: 0n }));
    expect(html).toMatch(buyOff);
    expect(text(html)).toContain(UNREAD);
    expect(text(html)).not.toContain("starts with the next purchase");
  });

  it("after the latest Tournament ended: Buy Gemas is on and the next purchase starts a new one", () => {
    const html = screen(wallet({ tournament: { n: 7n, start: NOW - 7_200, end: NOW - 60, sealGraceSecs: 3_600, pool: 0n } }));
    expect(html).not.toMatch(buyOff);
    expect(text(html)).toContain("Tournament 7 has ended. The next purchase starts a new one.");
  });

  it("during a Tournament: Buy Gemas is on and nothing needs explaining", () => {
    const html = screen(wallet());
    expect(html).not.toMatch(buyOff);
    expect(text(html)).not.toContain("next purchase");
  });
});

describe("Wallet and Buy Gemas during a Break", () => {
  const NOW = 1_799_900_000;
  const onBreak = wallet({ away: { breakUntil: NOW + 3 * 86_400, selfExclusionUntil: 0 } });
  const b = buyingOf(walletRead(onBreak), { failed: false, now: NOW });

  it("Wallet: Buy Gemas off, says when buying resumes, Cash out and balances stay", () => {
    const html = renderToStaticMarkup(<WalletScreen wallet={onBreak} buying={b} onBuy={vi.fn()} onCashOut={vi.fn()} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Cash out/);
    expect(text(html)).toContain("On a Break until");
    expect(text(html)).toContain("You can buy Gemas again then.");
    expect(text(html)).toContain("12.50");
  });

  it("Buy Gemas sheet: the button is off with the same line", () => {
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { buying: b })} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
    expect(text(html)).toContain("On a Break until");
  });
});

describe("Wallet and Buy Gemas while buying is stopped", () => {
  const paused = whilePaused({ kind: "open", n: 7n, end: 1_800_000_000 }, true);

  it("Wallet: Buy Gemas off with the reason, Cash out on, balances and the Tournament stay", () => {
    const html = renderToStaticMarkup(<WalletScreen wallet={wallet()} buying={paused} onBuy={vi.fn()} onCashOut={vi.fn()} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Cash out/);
    expect(text(html)).toContain(PURCHASES_CLOSED);
    expect(text(html)).toContain("$12.50");
    expect(text(html)).toContain("Tournament 7");
  });

  it("Buy Gemas sheet: says it calmly, not as an error, with the button off", () => {
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { buying: paused })} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Buy Gemas/);
    expect(text(html)).toContain(PURCHASES_CLOSED);
    expect(html).not.toContain('role="alert"');
    expect(text(html)).not.toContain(NOT_SENT);
  });

  it("Buy Gemas sheet, after a press it stopped: also says that nothing was taken", () => {
    const html = renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { buying: paused, stopped: true })} />);
    expect(text(html)).toContain(`${NOT_SENT} ${PURCHASES_CLOSED}`);
  });

  it("a purchase that went through, or is still going through, is shown as that", () => {
    expect(text(renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { buying: paused, step: "done", bought: 10n })} />))).toContain("+10 Gemas");
    expect(text(renderToStaticMarkup(<BuyGemasView {...buyProps(10n, { buying: paused, step: "earlier" })} />))).toContain("still going through");
  });
});
