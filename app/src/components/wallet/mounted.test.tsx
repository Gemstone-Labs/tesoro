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
  refresh: vi.fn(async () => true),
  buyGemas: vi.fn(async () => "sig"),
  cashOut: vi.fn(async () => "sig"),
}));
vi.mock("@/lib/account", () => ({
  useAccount: () => ({
    wallet: s.wallet,
    readFailed: s.readFailed,
    refresh: s.refresh,
    gemas: { available: 0, owned: 0, total: 0 },
    auth: { status: "signed-in", signer: { publicKey: {} }, getAccessToken: async () => null, addresses: { solana: "Ana" } },
  }),
}));
vi.mock("@/lib/wallet/send", () => ({ buyGemas: s.buyGemas, cashOut: s.cashOut }));

const { BuyGemasSheet } = await import("./BuyGemasSheet");
const { CashOutSheet } = await import("./CashOutSheet");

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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  s.readFailed = false;
  s.buyGemas.mockClear();
  s.refresh.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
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
    expect(text()).not.toContain("1 USDO or more");
    expect(button(/^Cash out/).disabled).toBe(true);
    await press(/^Try again/);
    expect(s.refresh).toHaveBeenCalledTimes(1);

    s.wallet = demoWallet();
    s.readFailed = false;
    mount(<CashOutSheet open onClose={() => {}} />);
    expect(text()).toContain("$12.50 available");
  });
});
