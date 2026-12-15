import { PublicKey } from "@solana/web3.js";
import { CORE_ID } from "../chain/core/pdas";
import type { TournamentState } from "../chain/core/tournament-state";
import { recordsDigest, recomputeDraw, type SealedRecord } from "./draw-check";
import { prizePlan } from "./rules";
import { pastTournament } from "./view";

/**
 * A recorded draw for tests: fixed Accounts, fixed randomness and a fixed on-chain state, so every run, reload and client
 * recomputes the same winners. Ana, Ben and Cy hold most of the TXP; Dee is excluded; a crowd of 30 holds the rest.
 */
const USDO = 1_000_000n;
const rules = { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100n * USDO, maxSmall: 4_096 };
const keyOf = (seed: number) => new PublicKey(new Uint8Array(32).fill(seed)).toBase58();
export const RANDOMNESS = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);

export function recordedRecords(): SealedRecord[] {
  const sizes = [5_000_000n, 3_000_000n, 1_500_000n, 410_000n, ...Array<bigint>(30).fill(3_000n)];
  let at = 0n;
  return sizes.map((txp, i) => {
    const r = { address: keyOf(100 + i), account: keyOf(1 + i), txp, sealedStart: at, excluded: i === 3 };
    at += txp;
    return r;
  });
}

export const ANA = keyOf(1);

/** The chain's state for Tournament 1 after the draw: big prize 1 claimed, half the small prizes paid, the rest waiting. */
export async function recordedDraw() {
  const records = recordedRecords();
  const totalTxp = 10_000_000n;
  const plan = prizePlan(170_000n * USDO, totalTxp, rules);
  const drawn = await recomputeDraw({ programId: CORE_ID.toBytes(), n: 1n, randomness: RANDOMNESS, totalTxp, plan }, records);
  const bigWinners: (PublicKey | null)[] = Array(11).fill(null);
  let bigToRollover = 0;
  for (const p of drawn.filter((d) => d.kind !== "small")) {
    if (p.to === "winner") bigWinners[p.arg] = new PublicKey(p.record!.account);
    else bigToRollover |= 1 << p.arg;
  }
  const smallDone = new Uint8Array(512);
  smallDone.fill(0xff, 0, 50);
  const t = {
    address: new PublicKey(new Uint8Array(32).fill(250)), n: 1n, start: 0, end: 1_000,
    rules: { prize: rules, maxPayoutPerTxp: 19_000n, sealGraceSecs: 60, reviewSecs: 600, claimSecs: 3_600 },
    stage: "drawn", totalTxp, recordsDigest: await recordsDigest(records), payer: new PublicKey(new Uint8Array(32).fill(251)), sealCursor: 0n, sealedAt: 2_000,
    frozen: 170_000n * USDO, plan, backup: false, drawFrom: 2_600,
    req: { asked: "magicblock", window: 0n, end: 0, pending: false, oraoSeed: new Uint8Array(32), oraoRequest: new PublicKey(new Uint8Array(32).fill(252)) },
    randomness: RANDOMNESS, drawnAt: 3_000, bigResolved: 11, bigWinners, bigToRollover, bigPaid: 0b10, smallDone,
  } as TournamentState;
  const listed = pastTournament(t, drawn, { small: new Map(), big: new Map() }, 3_100).prizes;
  return { t, records, listed };
}
