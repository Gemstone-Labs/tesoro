import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkDraw } from "./check";
import { buildReveal, myAwards, verifiedPrizes, wonWords } from "./reveal";
import { ANA, recordedDraw } from "./recorded-draw.fixture";
import type { PastPrize } from "./view";

const USDO = 1_000_000n;
const prize = (p: Partial<PastPrize> & Pick<PastPrize, "kind" | "index" | "number">): PastPrize => ({ arg: p.index, amount: String(100n * USDO), point: "1", account: "Other", state: "paid", signature: null, ...p });

// Grand to Ana (unclaimed), two big prizes (one rolled over), five small prizes in every state.
const draw = {
  prizes: [
    prize({ kind: "small", index: 0, number: 3, account: "Ben", state: "paid" }),
    prize({ kind: "big", index: 1, number: 2, amount: String(4_250n * USDO), account: "Cy", state: "rolled-over" }),
    prize({ kind: "grand", index: 0, number: 0, amount: String(42_500n * USDO), account: "Ana", state: "to-claim" }),
    prize({ kind: "big", index: 0, number: 1, amount: String(4_250n * USDO), account: "Dee", state: "claimed" }),
    prize({ kind: "small", index: 1, number: 4, account: "Ana", state: "waiting" }),
    prize({ kind: "small", index: 2, number: 5, account: null, point: null, state: "rolled-over" }),
    prize({ kind: "small", index: 3, number: 6, account: "Ben", state: "paid" }),
  ],
};
const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? String(x) : x));

describe("buildReveal", () => {
  it("plays the grand prize first, then big prizes in order, then the small prizes as one count", () => {
    const steps = buildReveal(draw.prizes, null);
    expect(steps.map((s) => s.id)).toEqual(["grand", "big", "small"]);
    const big = steps[1];
    expect(big.id === "big" && big.awards.map((a) => a.name)).toEqual(["Big prize 1", "Big prize 2"]);
  });

  it("tells drawn, paid, pending and rolled-over awards apart", () => {
    const [grand, big, small] = buildReveal(draw.prizes, null);
    expect(grand.id === "grand" && grand.awards[0].status).toBe("pending");
    expect(big.id === "big" && big.awards.map((a) => a.status)).toEqual(["paid", "rolled-over"]);
    expect(small).toMatchObject({ count: 4, counts: { paid: 2, drawn: 1, pending: 0, "rolled-over": 1 } });
  });

  it("counts the viewer's prizes, small ones too, for the You won moment; a rolled-over prize is not theirs", () => {
    expect(myAwards(buildReveal(draw.prizes, "Ana"))).toEqual({ count: 2, total: 42_500n * USDO + 100n * USDO });
    expect(myAwards(buildReveal(draw.prizes, "Cy"))).toEqual({ count: 0, total: 0n });
    expect(myAwards(buildReveal(draw.prizes, null))).toEqual({ count: 0, total: 0n });
  });

  it("names what the viewer won: the grand prize, a big prize, a prize, or a count", () => {
    expect(wonWords(buildReveal(draw.prizes, "Ana"))).toBe("You won 2 prizes:");
    expect(wonWords(buildReveal(draw.prizes, "Dee"))).toBe("You won a big prize:");
    expect(wonWords(buildReveal(draw.prizes, "Ben"))).toBe("You won 2 prizes:");
    expect(wonWords(buildReveal(draw.prizes.filter((p) => p.number !== 4), "Ana"))).toBe("You won the grand prize:");
    expect(wonWords(buildReveal(draw.prizes.filter((p) => p.number !== 6), "Ben"))).toBe("You won a prize:");
    expect(wonWords(buildReveal(draw.prizes, "Zed"))).toBeNull();
  });

  it("is the same for every viewer apart from what is theirs", () => {
    const strip = (me: string | null) => JSON.stringify(buildReveal(draw.prizes, me), (k, v) => (k === "mine" ? undefined : v));
    expect(strip("Ana")).toBe(strip("Zed"));
  });
});

describe("the reveal of a recorded draw", () => {
  async function reveal(shuffle: boolean) {
    const { t, records, listed } = await recordedDraw();
    const r = await checkDraw({ t, records: shuffle ? [...records].reverse() : records, onChain: null, oraoAnswer: null, listed: shuffle ? [...listed].reverse() : listed });
    expect(r.ok).toBe(true);
    return buildReveal(verifiedPrizes(listed, r.drawn), ANA);
  }

  it("shows the winners the browser's check recomputed, in the same steps on every reload and from every client", async () => {
    const first = await reveal(false);
    expect(json(await reveal(false))).toBe(json(first));
    expect(json(await reveal(true))).toBe(json(first));
    expect(json(first)).toMatchSnapshot();
  });

  it("takes each winner from the recomputed draw, not from the page's list", async () => {
    const { t, records, listed } = await recordedDraw();
    const { drawn } = await checkDraw({ t, records, onChain: null, oraoAnswer: null, listed });
    const tampered = listed.map((p) => (p.kind === "grand" ? { ...p, account: "Mallory" } : p));
    const [grand] = buildReveal(verifiedPrizes(tampered, drawn), null);
    expect(grand.id === "grand" && grand.awards[0].account).toBe(drawn[0].record!.account);
  });
});

describe("the reveal is read-only", () => {
  it("imports nothing that signs, sends or claims", () => {
    for (const file of ["./reveal.ts", "./useDrawCheck.ts", "./check.ts", "../../components/tournament/TournamentReveal.tsx"]) {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
      expect(imports.filter((i) => /claim|tournament-ix|signed-request|wallet|seat|tx-fit|demo-client/.test(i)), file).toEqual([]);
    }
  });
});
