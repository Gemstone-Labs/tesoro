import { describe, expect, it } from "vitest";
import { noticeKey, prizeNotices, NOTICE_MAX_AGE_SECS, type PrizeJson } from "./notices";

const NOW = 2_000_000_000;
const p = (o: Partial<PrizeJson>): PrizeJson => ({ n: 7, kind: "small-paid", prize: 0, amount: "100000000", signature: "s", blockTime: NOW - 60, ...o });

describe("prize notifications", () => {
  it("announces each new prize once, in plain words, and groups small prizes of one Tournament", () => {
    const prizes = [p({ kind: "big-won", prize: 0, amount: null }), p({ prize: 3 }), p({ prize: 9 }), p({ n: 6, prize: 1 })];
    const first = prizeNotices(prizes, new Set(), NOW);
    expect(first.lines).toEqual([
      "You won the grand prize of Tournament 7! Claim it on the Tournament page.",
      "You won 2 prizes ($200) in Tournament 7’s draw. They’re in your wallet.",
      "You won $100 in Tournament 6’s draw. It’s in your wallet.",
    ]);
    expect(prizeNotices(prizes, new Set(first.seen), NOW).lines).toEqual([]);
  });

  it("stays quiet about claims and old prizes, but remembers them", () => {
    const prizes = [p({ kind: "big-claimed", prize: 2 }), p({ blockTime: NOW - NOTICE_MAX_AGE_SECS - 1 })];
    const r = prizeNotices(prizes, new Set(), NOW);
    expect(r.lines).toEqual([]);
    expect(r.seen).toEqual(prizes.map(noticeKey));
  });
});
