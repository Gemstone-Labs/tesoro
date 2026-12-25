// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { AGE_UNREAD_TEXT, AgeRequiredError } from "@/lib/age";

/** Boarding on the real page and hook: only the chain reads, the wallet and the send are replaced. No car exists, so Board opens one. */
const s = vi.hoisted(() => ({ send: vi.fn(), ageCall: vi.fn<(step: string) => Promise<boolean>>() }));
const wallet = Keypair.generate().publicKey;
const auth = { status: "signed-in", signer: { publicKey: wallet, signSerialized: async (b: Uint8Array) => b }, getAccessToken: async () => null, openSignIn: () => undefined };
vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/play/railcar", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/account", () => ({ useAccount: () => ({ auth }) }));
vi.mock("@/lib/chain/client", () => ({ getChain: () => ({ base: { getAccountInfo: async () => null }, tee: async () => null }) }));
vi.mock("@/lib/chain/tx-fit", async (orig) => ({ ...(await orig<typeof import("@/lib/chain/tx-fit")>()), connReader: () => ({ many: async (keys: PublicKey[]) => keys.map((_, i) => (i === 0 ? { data: Buffer.alloc(8) } : null)) }) }));
vi.mock("./chain", async (orig) => ({ ...(await orig<typeof import("./chain")>()), decodeConfig: () => ({ operator: PublicKey.default, tables: 4, nextCar: 10n, boardingMatch: PublicKey.default }) }));
vi.mock("@/lib/seat/seat-key", () => ({ seatKeys: () => ({ forMatch: async () => ({ publicKey: Keypair.generate().publicKey }), find: async () => null }) }));
vi.mock("@/lib/chain/entry", () => ({ sendEntryTx: s.send }));
vi.mock("@/lib/chain/age-client", () => ({ ageCall: s.ageCall }));
vi.mock("@/components/how-to-play", () => ({ HowToPlay: () => null, HowToPlayTab: () => null }));
vi.mock("./RailcarStage", () => ({ RailcarStage: () => null }));

const { RailcarRoute } = await import("@/app/(app)/play/railcar/RailcarRoute");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
const text = () => host.textContent ?? "";
const button = (label: RegExp) => [...host.querySelectorAll("button")].find((el) => label.test(el.textContent ?? ""));
const press = (label: RegExp) => act(async () => { button(label)!.click(); await new Promise((r) => setTimeout(r, 20)); });
const BOARD = /^Board\b/;
const YES = /^I’m 18 or older$/;

beforeEach(async () => {
  s.send.mockReset().mockResolvedValue({ sig: "sig", sponsored: true, table: false });
  s.ageCall.mockReset().mockResolvedValue(true);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root.render(<RailcarRoute />); });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("asks in place of Board when the boarding is refused for the 18+ confirmation, then boards", async () => {
  s.send.mockRejectedValueOnce(new AgeRequiredError());
  await press(BOARD);
  expect(text()).toContain("Before your first purchase or Match, confirm you are 18 or older.");
  expect(button(BOARD)).toBeUndefined();
  expect(host.querySelector(".rc-error")).toBeNull();
  await press(YES);
  expect(s.ageCall.mock.calls.map((c) => c[0])).toEqual(["confirm"]);
  expect(s.send).toHaveBeenCalledTimes(2);
  expect(text()).not.toContain("18 or older");
});

it("an Account the server lets in boards with no question", async () => {
  await press(BOARD);
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.ageCall).not.toHaveBeenCalled();
  expect(text()).not.toContain("18 or older");
});

it("Not now boards nothing and leaves Board where it was", async () => {
  s.send.mockRejectedValueOnce(new AgeRequiredError());
  await press(BOARD);
  await press(/^Not now$/);
  expect(button(BOARD)).toBeTruthy();
  expect(s.send).toHaveBeenCalledTimes(1);
});

it("a confirmation that cannot be read is an error beside Board, not the question", async () => {
  s.send.mockRejectedValueOnce(new Error(AGE_UNREAD_TEXT));
  await press(BOARD);
  expect(host.querySelector(".rc-error")?.textContent).toBe(AGE_UNREAD_TEXT);
  expect(button(BOARD)).toBeTruthy();
  expect(button(YES)).toBeUndefined();
});

it("does not board a car while a step-off from it may still land", async () => {
  const { sendStepOff } = await import("./step-off-send");
  const { matchPda, accountPda } = await import("@/lib/chain/core/pdas");
  const { SponsorSentError } = await import("@/lib/chain/sponsor-client");
  const seat = { publicKey: Keypair.generate().publicKey } as never;
  let calls = 0;
  await sendStepOff({
    car: matchPda(accountPda(wallet), 0n).toBase58(), wallet: auth.signer as never, seat, seatSigner: (seat as { publicKey: PublicKey }).publicKey,
    build: async () => ({}) as never, selfPaid: async () => "sig",
    sponsored: async () => { if (!calls++) throw new SponsorSentError("not confirmed", { tx: "tx", meta: "{}", mac: "" }); return "sig"; },
  });
  // No longer ours to the server: nobody can say what became of it.
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 400 }));
  await press(BOARD);
  vi.unstubAllGlobals();
  expect(host.querySelector(".rc-error")?.textContent).toBe("Your step-off from this car is still finishing. Board again in a minute.");
  expect(s.send).not.toHaveBeenCalled();
});
