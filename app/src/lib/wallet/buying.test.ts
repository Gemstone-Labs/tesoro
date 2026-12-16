import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { tournamentOpens } from "@/lib/chain/core/ix";
import type { CoreConfig } from "@/lib/chain/core/state";
import { awayNotice, awayView } from "@/lib/chain/protections";
import { buyingOf, canBuy, purchaseLine, readOk, sameBuying } from "./buying";

const NOW = 1_800_000_000;
const WEEK = 7 * 24 * 3_600;
const weekly = { tournamentSecs: WEEK, sealGraceSecs: 3_600, latestTournament: 7n };
const fresh = { ...weekly, latestTournament: 0n };
const t7 = { n: 7n, end: NOW + 3_600, sealGraceSecs: 3_600 };
const ended7 = (ago: number) => ({ n: 7n, end: NOW - ago, sealGraceSecs: 3_600 });
const at = (now: number) => ({ failed: false, now });

describe("whether a Player can buy Gemas", () => {
  it("is still loading before the first read", () => {
    expect(buyingOf(null, at(NOW))).toEqual({ kind: "loading" });
  });

  it("is unread when the first read fails", () => {
    expect(buyingOf(null, { failed: true, now: NOW })).toEqual({ kind: "unread" });
  });

  it("is not set up while the network has no Config", () => {
    expect(buyingOf({ config: null, tournament: null }, at(NOW))).toEqual({ kind: "not-set-up" });
  });

  it("starts the first Tournament with the next purchase once set up", () => {
    expect(buyingOf({ config: fresh, tournament: null }, at(NOW))).toEqual({ kind: "opens-next", ended: null, opens: [1n] });
  });

  it("is unread when Config names a latest Tournament the read did not return: never the first Tournament", () => {
    expect(buyingOf({ config: weekly, tournament: null }, at(NOW))).toEqual({ kind: "unread" });
  });

  it("starts a new Tournament when the latest one has ended", () => {
    expect(buyingOf({ config: weekly, tournament: ended7(0) }, at(NOW))).toEqual({ kind: "opens-next", ended: 7n, opens: [8n] });
  });

  it("buys into the running Tournament until it ends", () => {
    expect(buyingOf({ config: weekly, tournament: t7 }, at(NOW))).toEqual({ kind: "open", n: 7n, end: NOW + 3_600 });
  });

  it("is unread when a later read fails, so no earlier balances or purchase stay on offer", () => {
    expect(buyingOf({ config: weekly, tournament: t7 }, { failed: true, now: NOW })).toEqual({ kind: "unread" });
  });
});

describe("Tournaments a purchase opens, as the transaction builds them", () => {
  const config = { ...weekly, latestTournament: 7n, usdoMint: Keypair.generate().publicKey } as unknown as CoreConfig;
  const payer = Keypair.generate().publicKey;

  it("2½ weeks after Tournament 7 ended: the purchase opens 8, 9 and 10, and says so", () => {
    const b = buyingOf({ config: weekly, tournament: ended7(2.5 * WEEK) }, at(NOW));
    expect(b).toEqual({ kind: "opens-next", ended: 7n, opens: [8n, 9n, 10n] });
    expect(canBuy(b)).toBe(true);
    expect(tournamentOpens({ config, tournament: ended7(2.5 * WEEK) }, "sells", payer, NOW).ixs).toHaveLength(3);
    expect(purchaseLine(b)).toBe("Tournaments 8 to 9 ended with no purchases. This purchase opens them and starts Tournament 10.");
  });

  it("3 weeks after: four must open, more than one purchase carries, so buying is paused and says so", () => {
    const b = buyingOf({ config: weekly, tournament: ended7(3 * WEEK) }, at(NOW));
    expect(b).toEqual({ kind: "behind", missed: 4 });
    expect(canBuy(b)).toBe(false);
    expect(() => tournamentOpens({ config, tournament: ended7(3 * WEEK) }, "sells", payer, NOW)).toThrow("4 Tournaments must open first");
    expect(purchaseLine(b)).toBe("Gema purchases are paused while we catch up on Tournaments. Try again in a moment.");
  });

  it("one missed Tournament reads as one", () => {
    expect(purchaseLine(buyingOf({ config: weekly, tournament: ended7(1.5 * WEEK) }, at(NOW)))).toBe("Tournament 8 ended with no purchases. This purchase opens it and starts Tournament 9.");
    expect(purchaseLine(buyingOf({ config: weekly, tournament: ended7(0) }, at(NOW)))).toBe("This purchase starts a new Tournament.");
    expect(purchaseLine(buyingOf({ config: weekly, tournament: t7 }, at(NOW)))).toBeNull();
  });

  it("tells a changed answer from the same one", () => {
    const before = buyingOf({ config: weekly, tournament: t7 }, at(NOW));
    expect(sameBuying(before, buyingOf({ config: weekly, tournament: t7 }, at(NOW + 60)))).toBe(true);
    expect(sameBuying(before, buyingOf({ config: weekly, tournament: t7 }, at(NOW + 3_600)))).toBe(false);
  });
});

describe("a Break or Self-Exclusion (tesoro_core require_can_play refuses buy_gemas)", () => {
  const away = (breakUntil: number, selfExclusionUntil = 0) => ({ breakUntil, selfExclusionUntil });

  it("turns buying off during a Break and says when it resumes, with Cash out still on", () => {
    const b = buyingOf({ config: weekly, tournament: t7, away: away(NOW + 7 * 86_400) }, at(NOW));
    expect(b).toEqual({ kind: "away", away: "break", until: NOW + 7 * 86_400 });
    expect(canBuy(b)).toBe(false);
    expect(readOk(b)).toBe(true);
    expect(purchaseLine(b)).toBe(`${awayNotice(awayView(away(NOW + 7 * 86_400), NOW))}. You can buy Gemas again then. You can still cash out.`);
  });

  it("names the Self-Exclusion when both run (it is the longer one)", () => {
    const b = buyingOf({ config: weekly, tournament: t7, away: away(NOW + 86_400, NOW + 200 * 86_400) }, at(NOW));
    expect(b).toEqual({ kind: "away", away: "self-exclusion", until: NOW + 200 * 86_400 });
    expect(purchaseLine(b)).toContain("Self-Excluded until");
  });

  it("is refused before the Tournament is looked at, as the program does", () => {
    expect(buyingOf({ config: weekly, tournament: ended7(3 * WEEK), away: away(NOW + 60) }, at(NOW)).kind).toBe("away");
  });

  it("ends at the second the Break ends (the program's now < break_until)", () => {
    expect(buyingOf({ config: weekly, tournament: t7, away: away(NOW) }, at(NOW)).kind).toBe("open");
  });
});
