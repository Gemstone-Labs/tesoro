import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { CORE_ID } from "../chain/core/pdas";
import type { TournamentState } from "../chain/core/tournament-state";
import { checkDraw } from "./check";
import { oraoRandomness, recomputeDraw, type SealedRecord } from "./draw-check";
import { prizePlan } from "./rules";
import { pastTournament } from "./view";

const USDO = 1_000_000n;
const rules = { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100n * USDO, maxSmall: 4_096 };
const key = () => Keypair.generate().publicKey.toBase58();

/** Ana, Ben, Cy and a crowd on one line; Dee excluded. */
function line(): SealedRecord[] {
  const sizes = [5_000_000n, 3_000_000n, 1_500_000n, 410_000n, ...Array<bigint>(30).fill(3_000n)];
  let at = 0n;
  return sizes.map((txp, i) => {
    const r = { address: key(), account: key(), txp, sealedStart: at, excluded: i === 3 };
    at += txp;
    return r;
  });
}

async function drawnTournament(o: { orao?: Uint8Array } = {}) {
  const records = line();
  const totalTxp = 10_000_000n;
  const plan = prizePlan(170_000n * USDO, totalTxp, rules);
  const randomness = o.orao ? await oraoRandomness(o.orao) : new Uint8Array(32).map((_, i) => i * 3);
  const drawn = await recomputeDraw({ programId: CORE_ID.toBytes(), n: 1n, randomness, totalTxp, plan }, records);
  const bigWinners: (PublicKey | null)[] = Array(11).fill(null);
  let bigToRollover = 0;
  for (const p of drawn.filter((d) => d.kind !== "small")) {
    if (p.to === "winner") bigWinners[p.arg] = new PublicKey(p.record!.account);
    else bigToRollover |= 1 << p.arg;
  }
  const smallDone = new Uint8Array(512).fill(0xff);
  const t = {
    address: Keypair.generate().publicKey, n: 1n, start: 0, end: 1_000, rules: { prize: rules, maxPayoutPerTxp: 19_000n, sealGraceSecs: 60, reviewSecs: 600, claimSecs: 3_600 },
    stage: "drawn", totalTxp, payer: Keypair.generate().publicKey, sealCursor: 0n, sealedAt: 2_000, frozen: 170_000n * USDO, plan, backup: !!o.orao, drawFrom: 2_600,
    req: { asked: o.orao ? "orao" : "magicblock", window: o.orao ? 24n : 0n, end: 0, pending: false, oraoSeed: new Uint8Array(32), oraoRequest: Keypair.generate().publicKey },
    randomness, drawnAt: 3_000, bigResolved: 11, bigWinners, bigToRollover, bigPaid: 0b10, smallDone,
  } as TournamentState;
  const onChain = new Map(records.map((r) => [r.address, { account: r.account, txp: r.txp, sealedStart: r.sealedStart, excluded: r.excluded }] as const));
  return { t, records, drawn, onChain };
}

describe("a past Tournament on the page", () => {
  it("lists every prize with its point, covering Account, state and payout transaction", async () => {
    const { t, drawn } = await drawnTournament();
    const past = pastTournament(t, drawn, { small: new Map([[0, "sig-small-0"]]), big: new Map([[1, "sig-big-1"]]) }, 3_100);
    expect(past.prizes).toHaveLength(861);
    expect(past.prizes[0]).toMatchObject({ kind: "grand", arg: 0, number: 0, amount: String(42_500n * USDO) });
    expect(past.prizes[1]).toMatchObject({ kind: "big", index: 0, arg: 1, state: "claimed", signature: "sig-big-1" });
    const small0 = past.prizes.find((p) => p.kind === "small" && p.index === 0)!;
    expect(small0.signature).toBe("sig-small-0");
    expect(["paid", "rolled-over"]).toContain(small0.state);
    expect(past.prizes.filter((p) => p.kind !== "small" && p.arg !== 1).every((p) => p.state === "to-claim" || p.state === "rolled-over")).toBe(true);
    expect(pastTournament(t, drawn, { small: new Map(), big: new Map() }, 3_000 + 3_600).prizes.filter((p) => p.state === "to-claim")).toEqual([]);
  });
});

describe("check the draw", () => {
  it("passes on the chain's own data, from MagicBlock or from ORAO", async () => {
    const mb = await drawnTournament();
    const listed = pastTournament(mb.t, mb.drawn, { small: new Map(), big: new Map() }, 3_100).prizes;
    const r = await checkDraw({ t: mb.t, records: mb.records, onChain: mb.onChain, oraoAnswer: null, listed });
    expect(r.lines.filter((l) => !l.ok)).toEqual([]);

    const answer = new Uint8Array(64).fill(5);
    const orao = await drawnTournament({ orao: answer });
    const oListed = pastTournament(orao.t, orao.drawn, { small: new Map(), big: new Map() }, 3_100).prizes;
    expect((await checkDraw({ t: orao.t, records: orao.records, onChain: new Map(), oraoAnswer: answer, listed: oListed })).ok).toBe(true);
    expect((await checkDraw({ t: orao.t, records: orao.records, onChain: new Map(), oraoAnswer: new Uint8Array(64).fill(6), listed: oListed })).ok).toBe(false);
  });

  it("fails when the copy of the records, the chain or the page disagree", async () => {
    const { t, records, drawn, onChain } = await drawnTournament();
    const listed = pastTournament(t, drawn, { small: new Map(), big: new Map() }, 3_100).prizes;
    const failing = async (o: Partial<Parameters<typeof checkDraw>[0]>) => (await checkDraw({ t, records, onChain, oraoAnswer: null, listed, ...o })).lines.filter((l) => !l.ok).map((l) => l.label);

    // A record moved: the line breaks and the chain disagrees.
    const moved = records.map((r, i) => (i === 5 ? { ...r, txp: r.txp + 1n } : r));
    expect(await failing({ records: moved })).toEqual(expect.arrayContaining([expect.stringMatching(/one line/), expect.stringMatching(/still on chain match/)]));
    // Two records swapped owners: the line is whole, but the chain says otherwise.
    const swapped = records.map((r, i) => (i === 0 ? { ...r, account: records[1].account } : i === 1 ? { ...r, account: records[0].account } : r));
    expect(await failing({ records: swapped })).toEqual(expect.arrayContaining([expect.stringMatching(/still on chain match/)]));
    // The chain gave the grand prize to someone else.
    const other = { ...t, bigWinners: t.bigWinners.map((w, i) => (i === 0 ? Keypair.generate().publicKey : w)) };
    expect(await failing({ t: other })).toEqual([expect.stringMatching(/winners the chain recorded/)]);
    // A big prize the admin voided after the draw keeps its winner and rolls over: the draw still checks out.
    const voided = { ...t, bigToRollover: t.bigToRollover | (t.bigWinners[1] ? 1 << 1 : 0) };
    expect(await failing({ t: voided })).toEqual([]);
    // The page shows a different winner.
    expect(await failing({ listed: listed.map((p, i) => (i === 0 ? { ...p, account: key() } : p)) })).toEqual([expect.stringMatching(/prizes on this page match/)]);
  });
});
