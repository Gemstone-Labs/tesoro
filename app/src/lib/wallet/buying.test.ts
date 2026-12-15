import { describe, expect, it } from "vitest";
import { buyingOf } from "./buying";

const NOW = 1_800_000_000;
const t7 = { n: 7n, end: NOW + 3_600 };

describe("whether a Player can buy Gemas", () => {
  it("is still loading before the first read", () => {
    expect(buyingOf(null, { failed: false, now: NOW })).toEqual({ kind: "loading" });
  });

  it("is unread when the first read fails", () => {
    expect(buyingOf(null, { failed: true, now: NOW })).toEqual({ kind: "unread" });
  });

  it("is not set up while the network has no Config", () => {
    expect(buyingOf({ setUp: false, tournament: null }, { failed: false, now: NOW })).toEqual({ kind: "not-set-up" });
  });

  it("starts the first Tournament with the next purchase once set up", () => {
    expect(buyingOf({ setUp: true, tournament: null }, { failed: false, now: NOW })).toEqual({ kind: "opens-next", ended: null });
  });

  it("starts a new Tournament when the latest one has ended", () => {
    expect(buyingOf({ setUp: true, tournament: { n: 7n, end: NOW } }, { failed: false, now: NOW })).toEqual({ kind: "opens-next", ended: 7n });
  });

  it("buys into the running Tournament until it ends", () => {
    expect(buyingOf({ setUp: true, tournament: t7 }, { failed: false, now: NOW })).toEqual({ kind: "open", n: 7n, end: NOW + 3_600 });
  });

  it("is unread when a later read fails, so no earlier balances or purchase stay on offer", () => {
    expect(buyingOf({ setUp: true, tournament: t7 }, { failed: true, now: NOW })).toEqual({ kind: "unread" });
  });
});
