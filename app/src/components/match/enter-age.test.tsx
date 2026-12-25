// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { AGE_UNREAD_TEXT, AgeRequiredError } from "@/lib/age";

const wallet = Keypair.generate().publicKey;
const s = vi.hoisted(() => ({
  replace: vi.fn(),
  offer: { kind: "offer" } as { kind: string },
  ageCall: vi.fn<(step: string) => Promise<boolean>>(),
  enterQueue: vi.fn(),
  enterQuickPlay: vi.fn(),
  createChallenge: vi.fn(),
  joinChallenge: vi.fn(),
}));
const auth = { status: "signed-in", signer: { publicKey: wallet }, getAccessToken: async () => null, openSignIn: () => undefined };
const account = { auth, snapshot: { accountKey: wallet, exists: true }, onChain: true, loading: false, gemas: { available: 50 }, refresh: async () => true };
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: s.replace }) }));
vi.mock("@/lib/account", () => ({ useAccount: () => account }));
vi.mock("@/lib/friends/FriendsProvider", () => ({ useFriends: () => ({ relation: () => "none", act: async () => undefined }) }));
vi.mock("@/components/friends/FriendPicker", () => ({ FriendPicker: () => null }));
vi.mock("@/components/deposit/GetGemasButton", () => ({ GetGemasButton: () => null }));
vi.mock("@/components/account/Player", () => ({ PlayerAvatar: () => null, usePlayerLabel: () => "Ben" }));
vi.mock("@/components/lobby/useQueue", () => ({ useQueue: () => null }));
vi.mock("@/lib/chain/read", () => ({ fetchMatch: async () => ({}) }));
vi.mock("@/lib/chain/challenge-offer", () => ({ challengeOffer: () => ({ game: "holdem", entry: 5, opener: "Ben", ...s.offer }) }));
vi.mock("@/lib/chain/age-client", () => ({ ageCall: s.ageCall }));
vi.mock("@/lib/chain/match-flow", () => ({
  ChallengeError: class extends Error {},
  QueueUnconfirmedError: class extends Error {},
  enterQueue: s.enterQueue,
  enterQuickPlay: s.enterQuickPlay,
  createChallenge: s.createChallenge,
  joinChallenge: s.joinChallenge,
}));

const { EnterMatch } = await import("./EnterMatch");
type Kind = Parameters<typeof EnterMatch>[0];

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
const text = () => host.textContent ?? "";
const button = (label: RegExp) => [...host.querySelectorAll("button")].find((el) => label.test(el.textContent ?? ""));
const press = (label: RegExp) => act(async () => { button(label)!.click(); });
const mount = (props: Kind) => act(async () => { root.render(<EnterMatch {...props} />); });
const YES = /^I’m 18 or older$/;

/** Every way into a Match from this page: what is pressed to enter, the call that enters, and where it leads. */
const ways: { name: string; props: Kind; go?: RegExp; call: ReturnType<typeof vi.fn>; result: unknown; to: string }[] = [
  { name: "Play now", props: { kind: "queue", entry: 5, game: "holdem" }, call: s.enterQueue, result: { id: "m-1", via: "joined" }, to: "/play/match/m-1" },
  { name: "Quick play", props: { kind: "queue", entry: 5, games: ["holdem", "vanguard"] }, call: s.enterQuickPlay, result: { id: "m-2", via: "joined", game: "vanguard" }, to: "/play/match/m-2" },
  { name: "a new Challenge", props: { kind: "challenge-new", entry: 5, game: "holdem" }, go: /^Open Challenge$/, call: s.createChallenge, result: "m-3", to: "/play/match/m-3" },
  { name: "a Challenge link", props: { kind: "challenge-join", id: "m-4" }, go: /^Accept Challenge$/, call: s.joinChallenge, result: undefined, to: "/play/match/m-4" },
];

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.clear();
  s.offer = { kind: "offer" };
  for (const f of [s.replace, s.enterQueue, s.enterQuickPlay, s.createChallenge, s.joinChallenge]) f.mockReset();
  s.ageCall.mockReset().mockResolvedValue(true);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

for (const w of ways) {
  describe(`the 18+ question on ${w.name}`, () => {
    const enter = async () => {
      await mount(w.props);
      if (w.go) await press(w.go);
    };

    it("is asked when the entry is refused for it, whatever this browser remembers, and then the entry goes on", async () => {
      localStorage.setItem(`tesoro:age18:${wallet.toBase58()}`, "1");
      w.call.mockRejectedValueOnce(new AgeRequiredError()).mockResolvedValueOnce(w.result);
      await enter();
      expect(text()).toContain("Before your first purchase or Match, confirm you are 18 or older.");
      expect(s.replace).not.toHaveBeenCalled();
      await press(YES);
      expect(s.ageCall.mock.calls.map((c) => c[0])).toEqual(["confirm"]);
      expect(w.call).toHaveBeenCalledTimes(2);
      expect(s.replace).toHaveBeenCalledWith(w.to);
    });

    it("is never asked of an Account the server lets in", async () => {
      w.call.mockResolvedValue(w.result);
      await enter();
      expect(s.replace).toHaveBeenCalledWith(w.to);
      expect(s.ageCall).not.toHaveBeenCalled();
      expect(text()).not.toContain("18 or older");
    });

    it("Not now enters nothing and goes back to the games", async () => {
      w.call.mockRejectedValueOnce(new AgeRequiredError());
      await enter();
      await press(/^Not now$/);
      expect(s.replace).toHaveBeenCalledWith("/play");
      expect(w.call).toHaveBeenCalledTimes(1);
    });

    it("a confirmation that cannot be read is a retry message, not the question", async () => {
      w.call.mockRejectedValueOnce(new Error(AGE_UNREAD_TEXT));
      await enter();
      expect(text()).toContain(AGE_UNREAD_TEXT);
      expect(button(/^Retry$/)).toBeTruthy();
      expect(button(YES)).toBeUndefined();
    });
  });
}

it("a Player already in the Challenge goes on to their Match with no question", async () => {
  s.offer = { kind: "yours" };
  s.joinChallenge.mockResolvedValue(undefined);
  await mount({ kind: "challenge-join", id: "m-4" });
  expect(s.replace).toHaveBeenCalledWith("/play/match/m-4");
  expect(s.ageCall).not.toHaveBeenCalled();
});

it("an answer that is not saved enters nothing, and can be given again", async () => {
  s.enterQueue.mockRejectedValueOnce(new AgeRequiredError()).mockResolvedValueOnce({ id: "m-1", via: "joined" });
  s.ageCall.mockRejectedValueOnce(new Error("That didn’t go through. Try again in a moment."));
  await mount({ kind: "queue", entry: 5, game: "holdem" });
  await press(YES);
  expect(text()).toContain("That didn’t go through.");
  expect(s.enterQueue).toHaveBeenCalledTimes(1);
  await press(YES);
  expect(s.replace).toHaveBeenCalledWith("/play/match/m-1");
});
