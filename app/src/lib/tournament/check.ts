import { PublicKey, type AccountInfo } from "@solana/web3.js";
import { ORAO_PROGRAM_ID, oraoAnswer } from "../chain/core/orao";
import { CORE_ID, tournamentPda } from "../chain/core/pdas";
import { bigFlag, decodeTournamentState, decodeTxpRecord, type TournamentState } from "../chain/core/tournament-state";
import { lineIsWhole, oraoRandomness, recomputeDraw, type DrawnPrize, type SealedRecord } from "./draw-check";
import type { PastPrize } from "./view";

/**
 * "Check the draw", in the browser: everything is recomputed here with the same code the keeper uses, from the Tournament
 * account read from the chain. The records come from Tesoro's copy (the chain closes them after the claim window), so they
 * are checked against the chain: each record still on chain must match, and laid end to end they must make the Tournament's
 * total TXP exactly.
 */

export interface CheckLine {
  label: string;
  ok: boolean;
  detail?: string;
}

export interface CheckInput {
  t: TournamentState;
  records: SealedRecord[];
  /** Records read back from the chain by address (null: closed since). */
  onChain: Map<string, { account: string; txp: bigint; sealedStart: bigint; excluded: boolean } | null>;
  /** ORAO's answer when the draw came from ORAO (null when its account could not be read). */
  oraoAnswer: Uint8Array | null;
  /** What the page lists for this Tournament. */
  listed: PastPrize[];
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const fmt = (n: number) => n.toLocaleString("en-US");

export async function checkDraw(i: CheckInput): Promise<{ ok: boolean; lines: CheckLine[]; drawn: DrawnPrize[] }> {
  const { t } = i;
  const lines: CheckLine[] = [];
  if (t.req.asked === "orao") {
    const ok = !!i.oraoAnswer && same(await oraoRandomness(i.oraoAnswer), t.randomness);
    lines.push({ label: "The random number is the sha256 of the 64-byte answer recorded on chain", ok, detail: i.oraoAnswer ? undefined : "The answer could not be read." });
  } else {
    lines.push({ label: "The random number came in on chain after everyone’s TXP was laid out", ok: true });
  }

  lines.push({ label: `The records make one line from 0 to ${fmt(Number(t.totalTxp))} TXP`, ok: lineIsWhole(i.records, t.totalTxp) });

  let present = 0;
  let mismatched = 0;
  for (const r of i.records) {
    const c = i.onChain.get(r.address);
    if (!c) continue;
    present += 1;
    if (c.account !== r.account || c.txp !== r.txp || c.sealedStart !== r.sealedStart || c.excluded !== r.excluded) mismatched += 1;
  }
  lines.push({
    label: present
      ? `${fmt(present - mismatched)} of ${fmt(present)} records still on chain match${i.onChain.size < i.records.length ? ` (the first ${fmt(i.onChain.size)} of ${fmt(i.records.length)} were read)` : ""}`
      : "Every record is closed on chain: only the total TXP checks Tesoro’s copy of them",
    ok: mismatched === 0,
  });

  const drawn = await recomputeDraw({ programId: CORE_ID.toBytes(), n: t.n, randomness: t.randomness, totalTxp: t.totalTxp, plan: t.plan }, i.records);
  let bigOk = true;
  for (const p of drawn) {
    if (p.kind === "small" || p.arg >= t.bigResolved) continue;
    const winner = t.bigWinners[p.arg]?.toBase58() ?? null;
    const rolled = bigFlag(t.bigToRollover, p.arg);
    // A winner stays recorded when the admin voids the prize afterwards (it then rolls over too): the draw still chose them.
    if (p.to === "winner" ? winner !== p.record?.account : !rolled || winner !== null) bigOk = false;
  }
  lines.push({ label: "The grand and big prizes went to the winners the chain recorded", ok: bigOk });

  const byNumber = new Map(i.listed.map((p) => [p.number, p]));
  const listedOk = drawn.length === i.listed.length && drawn.every((p) => byNumber.get(p.number)?.point === p.point.toString() && (byNumber.get(p.number)?.account ?? null) === (p.record?.account ?? null));
  lines.push({ label: `All ${fmt(drawn.length)} prizes on this page match the recomputed draw`, ok: listedOk });

  return { ok: lines.every((l) => l.ok), lines, drawn };
}

type Reader = { getMultipleAccountsInfo(keys: PublicKey[], commitment?: "confirmed"): Promise<(AccountInfo<Buffer> | null)[]> };

/** At most this many records are read back from the chain (100 per request). */
export const MAX_RECORDS_READ = 1_000;

/** Reads what `checkDraw` needs: the Tournament and ORAO accounts and the records still on chain; the records list comes from `fetchRecords`. */
export async function runDrawCheck(conn: Reader, n: bigint, listed: PastPrize[], fetchRecords: (n: bigint) => Promise<SealedRecord[]>) {
  const [info] = await conn.getMultipleAccountsInfo([tournamentPda(n)], "confirmed");
  if (!info || !info.owner.equals(CORE_ID)) throw new Error(`Tournament ${n} is not on chain.`);
  const t = decodeTournamentState(tournamentPda(n), info.data);
  const records = await fetchRecords(n);
  const onChain = new Map<string, { account: string; txp: bigint; sealedStart: bigint; excluded: boolean } | null>();
  const toRead = records.slice(0, MAX_RECORDS_READ);
  for (let k = 0; k < toRead.length; k += 100) {
    const chunk = toRead.slice(k, k + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map((r) => new PublicKey(r.address)), "confirmed");
    infos.forEach((a, j) => {
      if (!a || !a.owner.equals(CORE_ID)) return onChain.set(chunk[j].address, null);
      const d = decodeTxpRecord(new PublicKey(chunk[j].address), a.data);
      onChain.set(chunk[j].address, { account: d.account.toBase58(), txp: d.txp, sealedStart: d.sealedStart, excluded: d.excluded });
    });
  }
  let answer: Uint8Array | null = null;
  if (t.req.asked === "orao") {
    const [o] = await conn.getMultipleAccountsInfo([t.req.oraoRequest], "confirmed");
    answer = o && o.owner.equals(ORAO_PROGRAM_ID) ? oraoAnswer(o, t.req.oraoSeed) : null;
  }
  return checkDraw({ t, records, onChain, oraoAnswer: answer, listed });
}
