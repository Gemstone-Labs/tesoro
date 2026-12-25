import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const NOW = 2_000_000_000;
const state = vi.hoisted(() => ({ claimUntil: 0, status: "signed-in" }));
vi.mock("@/lib/account", () => ({ useAccount: () => ({ auth: { status: state.status, addresses: {} }, snapshot: { accountKey: { toBase58: () => "ana" } } }) }));
vi.mock("@/lib/tournament/useTournament", () => ({
  useServerNow: () => NOW,
  useTournament: () => ({ data: { now: NOW, past: [{ n: 7, claimUntil: state.claimUntil, prizes: [{ kind: "grand", index: 0, arg: 0, number: 0, amount: "118000000", account: "ana", state: "to-claim" }] }] } }),
}));
const { ClaimCards } = await import("./ClaimCards");

it("keeps a prize to claim on screen with its amount until it is claimed or its time ends", () => {
  state.claimUntil = NOW + 60;
  const html = renderToStaticMarkup(<ClaimCards />);
  expect(html).toContain("$118");
  expect(html).toContain('href="/tournament/claim?n=7&amp;prize=0"');
  state.claimUntil = NOW;
  expect(renderToStaticMarkup(<ClaimCards />)).toBe("");
});

it("shows nothing signed out", () => {
  Object.assign(state, { claimUntil: NOW + 60, status: "signed-out" });
  expect(renderToStaticMarkup(<ClaimCards />)).toBe("");
});
