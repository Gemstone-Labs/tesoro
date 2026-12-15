import { PublicKey, type AccountInfo } from "@solana/web3.js";
import { ORAO_PROGRAM_ID, oraoAnswer } from "../chain/core/orao";
import { CORE_ID, tournamentPda, txpRecordPda } from "../chain/core/pdas";
import { bigFlag, stageAtLeast, decodeTournamentState, decodeTxpRecord, type TournamentState } from "../chain/core/tournament-state";
import { verifyRecords, oraoRandomness, recomputeDraw, type DrawnPrize, type SealedRecord } from "./draw-check";
import type { PastPrize } from "./view";

export interface RecordSource {
  from: "copy" | "chain";
  records: SealedRecord[];
}

export interface CheckLine {
  label: string;
  ok: boolean;
  detail?: string;
}

export interface CheckInput {
  t: TournamentState;
  records: SealedRecord[];
  /** Null for the saved copy. Missing live addresses could not be read or closed since. */
  onChain: Map<string, Pick<SealedRecord, "account" | "txp" | "sealedStart" | "excluded">> | null;
  /** ORAO's answer when the draw came from ORAO (null when its account could not be read). */
  oraoAnswer: Uint8Array | null;
  /** What the page lists for this Tournament. */
  listed: PastPrize[];
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const fmt = (n: number) => n.toLocaleString("en-US");

export async function checkDraw(i: CheckInput): Promise<{ ok: boolean; lines: CheckLine[]; drawn: DrawnPrize[] }> {
  const { t } = i;
  if (!stageAtLeast(t.stage, "drawn")) {
    return { ok: false, lines: [{ label: "The draw is final", ok: false }], drawn: [] };
  }
  const lines: CheckLine[] = [];
  if (t.req.asked === "orao") {
    const ok = !!i.oraoAnswer && same(await oraoRandomness(i.oraoAnswer), t.randomness);
    lines.push({ label: "The random number is the sha256 of the 64-byte answer recorded on chain", ok, detail: i.oraoAnswer ? undefined : "The answer could not be read." });
  } else {
    lines.push({ label: "The random number came in on chain after everyone’s TXP was laid out", ok: true });
  }

  const { whole, verified } = await verifyRecords(i.records, t);
  lines.push({ label: `The records make one line from 0 to ${t.totalTxp.toLocaleString("en-US")} TXP`, ok: whole });
  const live = i.onChain;
  lines.push({
    label: live ? "The TXP ranges match the on-chain fingerprint" : "The saved copy matches the on-chain fingerprint made before the draw",
    ok: verified,
    detail: live ? undefined : "This checks each Account’s share of TXP. Later exclusions come from the saved copy and aren’t verified.",
  });
  if (live) {
    const matches = i.records.filter((r) => {
      const c = live.get(r.address);
      return c && c.account === r.account && c.txp === r.txp && c.sealedStart === r.sealedStart && c.excluded === r.excluded;
    }).length;
    lines.push({
      label: live.size < i.records.length
        ? `Only ${fmt(live.size)} of ${fmt(i.records.length)} records still on chain could be read`
        : `${fmt(matches)} of ${fmt(i.records.length)} records still on chain match, including exclusions`,
      ok: matches === i.records.length,
      detail: live.size < i.records.length ? "Try again later to check exclusions." : undefined,
    });
  }

  if (!verified) return { ok: false, lines, drawn: [] };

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

/** What `runDrawCheck` compares the listed prizes on: each prize's number, point and winner. Payouts and page polls leave it unchanged. */
export const drawKey = (n: number, listed: Pick<PastPrize, "number" | "point" | "account">[]): string =>
  `${n}:${listed.map((p) => `${p.number}/${p.point ?? "-"}/${p.account ?? "-"}`).join(",")}`;

/** The saved copy needs just the Tournament fingerprint. Live records also verify the review flags. */
export async function runDrawCheck(conn: Reader, n: bigint, listed: PastPrize[], fetchRecords: (n: bigint) => Promise<RecordSource>) {
  const [info] = await conn.getMultipleAccountsInfo([tournamentPda(n)], "confirmed");
  if (!info || !info.owner.equals(CORE_ID)) throw new Error(`Tournament ${n} is not on chain.`);
  const t = decodeTournamentState(tournamentPda(n), info.data);
  const { records, from } = await fetchRecords(n);
  const onChain: CheckInput["onChain"] = from === "chain" ? new Map() : null;
  for (let k = 0; onChain && k < records.length; k += 100) {
    const chunk = records.slice(k, k + 100);
    const keys = chunk.map((r) => txpRecordPda(n, new PublicKey(r.account)));
    // A failed live read leaves the exclusion check incomplete. The seal can still be checked.
    const infos = await conn.getMultipleAccountsInfo(keys, "confirmed").catch(() => null);
    if (!infos || infos.length !== keys.length) break;
    infos.forEach((a, j) => {
      if (!a || !a.owner.equals(CORE_ID)) return;
      const d = decodeTxpRecord(keys[j], a.data);
      if (!d.sealed || d.n !== n || keys[j].toBase58() !== chunk[j].address) throw new Error("The records don’t match this Tournament.");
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
