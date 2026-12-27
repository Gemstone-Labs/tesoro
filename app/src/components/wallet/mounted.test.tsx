// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoWallet } from "@/lib/chain/fixture";
import type { WalletState } from "@/lib/chain/core/state";
import { UNREAD } from "@/lib/wallet/buying";

const s = vi.hoisted(() => ({
  wallet: null as WalletState | null,
  readFailed: false,
  gemas: 0,
  refresh: vi.fn(async () => true),
  buyGemas: vi.fn(async () => "sig"),
  cashOut: vi.fn(async () => "sig"),
  ageCall: vi.fn<(step: string) => Promise<boolean>>(),
}));
vi.mock("@/lib/account", () => ({
  useAccount: () => ({
    wallet: s.wallet,
    readFailed: s.readFailed,
    refresh: s.refresh,
    gemas: { available: s.gemas, owned: s.gemas, total: s.gemas },
    auth: { status: "signed-in", signer: { publicKey: {} }, getAccessToken: async () => null, addresses: { solana: "Ana" } },
  }),
}));
vi.mock("@/lib/wallet/send", () => ({ buyGemas: s.buyGemas, cashOut: s.cashOut }));
vi.mock("@/lib/chain/age-client", () => ({ ageCall: s.ageCall }));
vi.mock("@/lib/chain/client", () => ({ getChain: () => ({ base: {} }) }));

const { BuyGemasSheet } = await import("./BuyGemasSheet");
const { CashOutSheet } = await import("./CashOutSheet");
const { AGE_UNREAD_TEXT, AgeRequiredError } = await import("@/lib/age");
const { PURCHASES_CLOSED, PurchasesClosedError } = await import("@/lib/chain/purchases-closed");
const { PURCHASES_ROUTE, resetPurchasesForTest } = await import("@/lib/chain/purchases");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const END = 1_900_000_000;
let root: Root;
let host: HTMLElement;

const mount = (ui: React.ReactNode) => act(() => root.render(ui));
const text = () => host.textContent ?? "";
const button = (label: RegExp) => {
  const b = [...host.querySelectorAll("button")].find((el) => label.test(el.textContent ?? ""));
  if (!b) throw new Error(`no button ${label} in: ${text()}`);
  return b;
};
const press = (label: RegExp) => act(async () => { button(label).click(); });

/** What the app's server says of the purchases switch; `rest` answers every other route. */
const sale = { closed: false };
const serve = (rest: () => Promise<Response> = async () => new Response("{}", { status: 404 })) => vi.stubGlobal("fetch", async (url: string) => (url === PURCHASES_ROUTE ? Response.json(sale) : rest()));

beforeEach(() => {
  resetPurchasesForTest();
  sale.closed = false;
  serve();
  vi.useFakeTimers({ toFake: ["Date"] });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  s.readFailed = false;
  s.gemas = 0;
  s.buyGemas.mockClear();
  s.refresh.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Buy Gemas sheet, kept open while a Tournament ends", () => {
  it("does not send when the answer changed since it was shown, and shows the new one first", async () => {
    s.wallet = demoWallet({ tournament: { n: 7n, start: END - 604_800, end: END, sealGraceSecs: 3_600, pool: 0n } });
    vi.setSystemTime((END - 1) * 1000);
    mount(<BuyGemasSheet open onClose={() => {}} intent={null} />);
    expect(text()).not.toContain("starts");

    vi.setSystemTime((END + 1) * 1000); // the sheet's clock has not ticked yet
    await press(/^Buy 10 Gemas/);
    expect(s.buyGemas).not.toHaveBeenCalled();
    expect(text()).toContain("This changed while the sheet was open.");
    expect(text()).toContain("This purchase starts a new Tournament.");

    await press(/^Buy 10 Gemas/);
    expect(s.buyGemas).toHaveBeenCalledTimes(1);
    expect(s.buyGemas.mock.calls[0]).toContain(END + 1);
  });

  it("sends at once when nothing changed, with the time it checked", async () => {
    s.wallet = demoWallet({ tournament: { n: 7n, start: END - 604_800, end: END, sealGraceSecs: 3_600, pool: 0n } });
    vi.setSystemTime((END - 100) * 1000);
    mount(<BuyGemasSheet open onClose={() => {}} intent={null} />);
    vi.setSystemTime((END - 90) * 1000);
    await press(/^Buy 10 Gemas/);
    expect(s.buyGemas).toHaveBeenCalledTimes(1);
    expect(s.buyGemas.mock.calls[0]).toContain(END - 90);
  });
});

describe("Buy Gemas sheet, for a Player with no stored 18+ confirmation", () => {
  const ask = /^I’m 18 or older$/;
  beforeEach(() => {
    s.wallet = demoWallet({ tournament: { n: 7n, start: END - 604_800, end: END, sealGraceSecs: 3_600, pool: 0n } });
    vi.setSystemTime((END - 100) * 1000);
    s.ageCall.mockReset().mockResolvedValue(true);
  });

  it("asks when the purchase is refused for it, saves the answer, and goes on with the same purchase", async () => {
    s.buyGemas.mockRejectedValueOnce(new AgeRequiredError());
    mount(<BuyGemasSheet open onClose={() => {}} intent={null} />);
    expect(text()).not.toContain("18 or older");
    await press(/^20$/);
    await press(/^Buy 20 Gemas/);
    expect(text()).toContain("Before your first purchase or Match, confirm you are 18 or older.");
    expect(s.ageCall).not.toHaveBeenCalled();
    await press(ask);
    expect(s.ageCall.mock.calls.map((c) => c[0])).toEqual(["confirm"]);
    expect(s.buyGemas).toHaveBeenCalledTimes(2);
    expect(text()).toContain("+20 Gemas");
  });

  it("Not now goes back to the amount they picked and buys nothing", async () => {
    s.buyGemas.mockRejectedValueOnce(new AgeRequiredError());
    mount(<BuyGemasSheet open onClose={() => {}} intent={null} />);
    await press(/^20$/);
    await press(/^Buy 20 Gemas/);
    await press(/^Not now$/);
    expect(button(/^Buy 20 Gemas/).disabled).toBe(false);
    expect(s.buyGemas).toHaveBeenCalledTimes(1);
    expect(s.ageCall).not.toHaveBeenCalled();
  });

  it("an answer that is not saved buys nothing: it says so and can be given again", async () => {
    s.buyGemas.mockRejectedValueOnce(new AgeRequiredError());
    s.ageCall.mockRejectedValueOnce(new Error("That didn’t go through. Try again in a moment."));
    mount(<BuyGemasSheet open onClose={() => {}} intent={null} />);
    await press(/^Buy 10 Gemas/);
    await press(ask);
    expect(text()).toContain("That didn’t go through.");
    expect(s.buyGemas).toHaveBeenCalledTimes(1);
    await press(ask);
    expect(s.buyGemas).toHaveBeenCalledTimes(2);
  });

  it("a confirmation that cannot be read is a try-again message, not the question", async () => {
    s.buyGemas.mockRejectedValueOnce(new Error(AGE_UNREAD_TEXT));
    mount(<BuyGemasSheet open onClose={() => {}} intent={null} />);
    await press(/^Buy 10 Gemas/);
    expect(text()).toContain(AGE_UNREAD_TEXT);
    expect(button(/^Try again$/)).toBeTruthy();
    expect(() => button(ask)).toThrow();
  });
});

describe("Buy Gemas sheet, while buying is stopped", () => {
  const open = async () => act(async () => root.render(<BuyGemasSheet open onClose={() => {}} intent={null} />));
  beforeEach(() => {
    localStorage.clear();
    s.wallet = demoWallet({ tournament: { n: 7n, start: END - 604_800, end: END, sealGraceSecs: 3_600, pool: 0n } });
    vi.setSystemTime((END - 100) * 1000);
  });

  it("opened after it stopped: says so, and there is nothing to press", async () => {
    sale.closed = true;
    await open();
    expect(text()).toContain(PURCHASES_CLOSED);
    expect(button(/^Buy Gemas$/).disabled).toBe(true);
    expect(text()).not.toContain("nothing was taken");
  });

  it("open since before it stopped: the press ends in the same calm line and says nothing was taken, never in an error", async () => {
    await open();
    s.buyGemas.mockImplementationOnce(async () => {
      sale.closed = true;
      await (await import("@/lib/chain/purchases")).readPurchases();
      throw new PurchasesClosedError();
    });
    await press(/^Buy 10 Gemas/);
    expect(text()).toContain("nothing was taken");
    expect(text()).toContain(PURCHASES_CLOSED);
    expect(() => button(/^Try again$/)).toThrow();
    expect(button(/^Buy Gemas$/).disabled).toBe(true);
  });

  it("a purchase sent before it stopped is followed to its end and shown as gone through", async () => {
    sale.closed = true;
    localStorage.setItem("tesoro:last-purchase:Ana", JSON.stringify({ id: "first", at: Date.now(), state: "sent", amount: "20000000", tx: { tx: "tx", meta: "{}", mac: "mac" } }));
    serve(async () => Response.json({ outcome: "landed", signature: "first-sig" }));
    await open();
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(text()).toContain("+20 GemasYour last purchase went through.");
  });
});

describe("Cash out sheet, open when an Account refresh fails", () => {
  it("shows the failure with Try again instead of $0.00, and the balance again once a read succeeds", async () => {
    s.wallet = demoWallet();
    mount(<CashOutSheet open onClose={() => {}} />);
    expect(text()).toContain("$12.50 available");

    s.wallet = null;
    s.readFailed = true;
    mount(<CashOutSheet open onClose={() => {}} />);
    expect(text()).toContain(UNREAD);
    expect(text()).not.toContain("$0.00");
    expect(text()).not.toContain("$1.00 or more");
    expect(button(/^Cash out/).disabled).toBe(true);
    await press(/^Try again/);
    expect(s.refresh).toHaveBeenCalledTimes(1);

    s.wallet = demoWallet();
    s.readFailed = false;
    mount(<CashOutSheet open onClose={() => {}} />);
    expect(text()).toContain("$12.50 available");
  });
});

describe("Buy Gemas sheet, the suggested amount after a failed read", () => {
  const live = () => demoWallet({ tournament: { n: 7n, start: END - 604_800, end: END, sealGraceSecs: 3_600, pool: 0n } });
  const amount = () => (host.querySelector('input[aria-label="Gemas to buy"]') as HTMLInputElement).value;
  const intent = { game: "block-puzzle" as const, need: 10 };

  it("follows the Gemas the recovered read shows while the Player hasn't touched it", async () => {
    s.wallet = live();
    s.gemas = 8; // the snapshot kept through a failed read: 8 Gemas the Player has since spent
    s.readFailed = true;
    vi.setSystemTime((END - 100) * 1000);
    mount(<BuyGemasSheet open onClose={() => {}} intent={intent} />);
    expect(text()).toContain("couldn’t be loaded");

    s.gemas = 0;
    s.readFailed = false;
    mount(<BuyGemasSheet open onClose={() => {}} intent={intent} />);
    expect(amount()).toBe("10");
    expect(button(/^Buy 10 Gemas/).disabled).toBe(false);
  });

  it("keeps an amount the Player typed", async () => {
    s.wallet = live();
    s.gemas = 8;
    vi.setSystemTime((END - 100) * 1000);
    mount(<BuyGemasSheet open onClose={() => {}} intent={intent} />);
    const input = host.querySelector('input[aria-label="Gemas to buy"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "5");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(amount()).toBe("5");
    s.gemas = 0;
    mount(<BuyGemasSheet open onClose={() => {}} intent={intent} />);
    expect(amount()).toBe("5");
  });
});

describe("a sheet opened again before the last purchase or cash-out had an outcome", () => {
  const cases = {
    purchase: { sheet: () => <BuyGemasSheet open onClose={() => {}} intent={null} />, form: /^Buy 10 Gemas/, send: s.buyGemas, landed: "+20 GemasYour last purchase went through." },
    "cash-out": { sheet: () => <CashOutSheet open onClose={() => {}} />, form: /^Cash out/, send: s.cashOut, landed: "$20.00Your last cash-out went through." },
  } as const;
  let answer: (outcome: object) => void;
  const leave = (move: string) => localStorage.setItem(`tesoro:last-${move}:Ana`, JSON.stringify({ id: "first", at: Date.now(), state: "sent", amount: "20000000", tx: { tx: "tx", meta: "{}", mac: "mac" } }));
  beforeEach(() => {
    localStorage.clear();
    s.cashOut.mockClear();
    s.wallet = demoWallet({ usdo: 50_000_000n, tournament: { n: 7n, start: END - 604_800, end: END, sealGraceSecs: 3_600, pool: 0n } });
    vi.setSystemTime((END - 100) * 1000);
    serve(() => new Promise<Response>((resolve) => (answer = (outcome) => resolve(Response.json(outcome)))));
  });
  const hear = (outcome: object) => act(async () => { answer(outcome); await new Promise((r) => setTimeout(r, 20)); });

  for (const [move, c] of Object.entries(cases)) {
    it(`${move}: says it is still going through, then that it went through, and never shows a blank form meanwhile`, async () => {
      leave(move);
      await act(async () => root.render(c.sheet()));
      expect(text()).toContain(`Your last ${move} is still going through…`);
      expect(() => button(c.form)).toThrow();
      await hear({ outcome: "landed", signature: "first-sig" });
      expect(text()).toContain(c.landed);
      expect(s.refresh).toHaveBeenCalled();
      expect(c.send).not.toHaveBeenCalled();
    });
    it(`${move}: says when it did not go through, and lets the Player try again`, async () => {
      leave(move);
      await act(async () => root.render(c.sheet()));
      await hear({ outcome: "expired" });
      expect(text()).toContain("That didn’t go through, so nothing was taken. If you try again, your wallet pays the network fee.");
      await press(/^Try again$/);
      await press(c.form);
      expect(c.send).toHaveBeenCalledTimes(1);
    });
    it(`${move}: when nobody can say, asks the Player to check, with a fresh balance, before the form comes back`, async () => {
      leave(move);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      await act(async () => root.render(c.sheet()));
      vi.stubGlobal("fetch", async () => new Response("{}", { status: 400 }));
      await hear({});
      await act(async () => { await new Promise((r) => setTimeout(r, 3_100)); });
      expect(text()).toContain(`We can’t tell whether your last ${move} went through. Check your ${move === "purchase" ? "Gemas" : "USDC"} first.`);
      expect(s.refresh).toHaveBeenCalled();
      expect(c.send).not.toHaveBeenCalled();
      await press(/^Try again$/);
      await press(c.form);
      expect(c.send).toHaveBeenCalledTimes(1);
    });
    const warning = `We can’t tell whether your last ${move} went through. Check your ${move === "purchase" ? "Gemas" : "USDC"} first. If you try again, your wallet pays the network fee.`;
    const unclear = (ago = 0) => localStorage.setItem(`tesoro:last-${move}:Ana`, JSON.stringify({ id: "first", at: Date.now() - ago, state: "unclear", amount: "20000000" }));
    /** The warning is up and the form is not; only the press after it sends, and says which note this sheet warned about. */
    const warnsThenSends = async () => {
      expect(text()).toContain(warning);
      expect(() => button(c.form)).toThrow();
      expect(s.refresh).toHaveBeenCalled();
      expect(c.send).not.toHaveBeenCalled();
      await press(/^Try again$/);
      await press(c.form);
      expect(c.send).toHaveBeenCalledTimes(1);
      expect(c.send.mock.calls[0]).toContain("first");
    };
    it(`${move}: a sheet closed before the warning came shows it when opened again`, async () => {
      leave(move);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      await act(async () => root.render(c.sheet()));
      await act(async () => root.render(null));
      vi.stubGlobal("fetch", async () => new Response("{}", { status: 400 }));
      await hear({});
      await act(async () => { await new Promise((r) => setTimeout(r, 3_100)); });
      expect(JSON.parse(localStorage.getItem(`tesoro:last-${move}:Ana`)!)).toMatchObject({ id: "first", state: "unclear" });
      s.refresh.mockClear();
      await act(async () => root.render(c.sheet()));
      await warnsThenSends();
    });
    it(`${move}: every sheet that opens on an unclear one warns for itself, however old it is`, async () => {
      unclear(60 * 60_000);
      await act(async () => root.render(c.sheet()));
      expect(text()).toContain(warning);
      await act(async () => root.render(null));
      s.refresh.mockClear();
      await act(async () => root.render(c.sheet()));
      await warnsThenSends();
    });
    it(`${move}: a form already open warns before it sends when the warning came up in another tab`, async () => {
      await act(async () => root.render(c.sheet()));
      unclear();
      await press(c.form);
      await warnsThenSends();
    });
    it(`${move}: a form already open looks before it sends`, async () => {
      await act(async () => root.render(c.sheet()));
      leave(move);
      await press(c.form);
      expect(text()).toContain(`Your last ${move} is still going through…`);
      await hear({ outcome: "landed", signature: "first-sig" });
      expect(text()).toContain(c.landed);
      expect(c.send).not.toHaveBeenCalled();
    });
  }
});
