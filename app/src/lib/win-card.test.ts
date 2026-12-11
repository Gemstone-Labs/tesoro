import { describe, expect, it } from "vitest";
import type { ChainMatch } from "@/lib/chain/read";
import { storedWorkedRide } from "@/games/railcar/fixtures";
import { parseWinKey, winCardData, winCardFromRow, winningSeat, winShareText } from "./win-card";

const A = "AaaaPlayer11111111111111111111111111111111";
const B = "BbbbPlayer22222222222222222222222222222222";
const side = (player: string, over: object = {}) => ({ player, funder: player, shareBps: 0, ...over });
const match = (over: Partial<ChainMatch> = {}): ChainMatch =>
  ({
    id: `${A}-7`,
    game: "block-puzzle",
    status: "settled",
    entry: 1000,
    sides: [side(A), side(B)],
    fees: { platformBps: 500, studioBps: 500, leaderboardBps: 100 },
    winner: null,
    session: { settled: true, result: "opener", scores: [10, 5], seed: 0n },
    ...over,
  }) as ChainMatch;

describe("parseWinKey", () => {
  it("takes `<opener>-<n>` keys only", () => {
    const opener = "9A69cBNqH3w2YqW1ZxKtRrQmLyV8bDfE4cNhUjSgPoTa";
    expect(parseWinKey(`${opener}-7`)).toEqual({ opener, n: 7n });
    for (const bad of ["14335668317537", "0", "-1", "abc", "", `${opener}-01`, `${opener}-`]) expect(parseWinKey(bad)).toBeNull();
  });
});

describe("winCardFromRow", () => {
  it("shows the history's winner with their Profile and the Gemas they gained", () => {
    const row = { id: "o-7", game: "holdem", entry: 1000, winner: A, gemas: 780 };
    expect(winCardFromRow(row, { name: "Ana", avatar: { kind: "animal", index: 2 } })).toMatchObject({ id: "o-7", game: "holdem", entry: 1000, gemas: 780, name: "Ana", avatar: 3 });
    expect(winCardFromRow(row, null)?.name).toContain("…");
  });
  it("a Railcar ride's card: its last Player off, when they jumped, when the bomb went off and how many rode", () => {
    const ride = storedWorkedRide({ brake: true });
    const dee = ride.ride.places[0];
    const lastOff = ride.ride.seats.find((s) => s.player === dee.player)!;
    const card = winCardFromRow({ id: ride.id, game: "railcar", entry: ride.entry, winner: dee.player, gemas: 0, txp: dee.txp, ride: ride.ride }, { name: "Dee", avatar: { kind: "animal", index: 2 } });
    // Dee off at 0:29; the bomb at 0:30 of track went off at 0:32 on the clock after Dee's Brake at 0:20 (2.5 s lost).
    expect(card).toMatchObject({ game: "railcar", gemas: 0, txp: dee.txp, name: "Dee", ride: { seated: 5, lastOffMs: lastOff.jumpMs, wallMs: 32_500 } });
    expect(lastOff.jumpMs).toBe(29_000);
    expect(winShareText(card!)).toBe(`I was last off a Railcar ride and won ${dee.txp} TXP on @PlayTesoro. The bomb went off at 0:32.`);
  });
  it("is null for a Game this app does not play", () => {
    expect(winCardFromRow({ id: "o-7", game: "chess", entry: 1, winner: A, gemas: 1 }, null)).toBeNull();
  });
});

describe("winningSeat", () => {
  it("is the winner of a settled Match", () => {
    expect(winningSeat(match())).toBe(0);
    expect(winningSeat(match({ session: { settled: true, result: "joiner", scores: [1, 2], seed: 0n } }))).toBe(1);
    expect(winningSeat(match({ game: "holdem", session: null, winner: "joiner" }))).toBe(1);
  });
  it("is null for every Match without a winner", () => {
    expect(winningSeat(match({ status: "open" }))).toBeNull();
    expect(winningSeat(match({ status: "active" }))).toBeNull();
    expect(winningSeat(match({ status: "refunded" }))).toBeNull();
    expect(winningSeat(match({ session: { settled: true, result: "draw", scores: [1, 1], seed: 0n } }))).toBeNull();
    expect(winningSeat(match({ session: { settled: false, result: "opener", scores: [1, 0], seed: 0n } }))).toBeNull();
    expect(winningSeat(match({ game: "holdem", session: null, winner: null }))).toBeNull();
  });
});

describe("winCardData", () => {
  it("shows the winner's Profile and the Gemas a private win takes", () => {
    const w = winCardData(match({ challenge: true }), { name: "Ana", avatar: { kind: "animal", index: 2 } });
    expect(w).toMatchObject({ id: `${A}-7`, game: "block-puzzle", entry: 1000, gemas: 1000, name: "Ana", avatar: 3, hex: "#F08A1C" });
  });
  it("falls back to the short key and a key-derived avatar", () => {
    const w = winCardData(match(), null)!;
    expect(w.name).toContain("…");
    expect(w.avatar).toBeGreaterThanOrEqual(1);
    expect(w.avatar).toBeLessThanOrEqual(12);
  });
  it("is null when nobody won", () => {
    expect(winCardData(match({ status: "refunded" }), null)).toBeNull();
  });
  it("a public win earns TXP and no Gemas, a private one the loser's entry in Gemas", () => {
    const pub = winCardData(match({ challenge: false }), null)!;
    expect(pub).toMatchObject({ gemas: 0, txp: 100 * pub.entry });
    const priv = winCardData(match({ challenge: true }), null)!;
    expect(priv).toMatchObject({ gemas: priv.entry, txp: 0 });
  });
});

describe("winShareText", () => {
  it("names the Game and the Gemas", () => {
    expect(winShareText({ game: "holdem", gemas: 1890, entry: 1000 })).toBe("I just won 1,890 Gemas in a Buckshot Hold'em Match on @PlayTesoro.");
    expect(winShareText({ game: "holdem", gemas: 0, txp: 500, entry: 5 })).toBe("I just won 500 TXP in a Buckshot Hold'em Match on @PlayTesoro.");
  });
});
