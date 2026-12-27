import { PublicKey } from "@solana/web3.js";
import { receiptPda as settledPda } from "../../app/src/lib/chain/core/pdas.ts";
import { CLEAN_UP, act, type Ctx } from "./act.ts";
import { buildAlert, recordBuilds } from "./build.ts";
import { shortKey } from "./env.ts";
import { closeOldPairs, closeOldReceipts, groupsOf } from "./reclaim.ts";
import type { SweepDeps } from "./sweeps.ts";

/** Can an Assignment be closed: tesoro_core froze its Match (receipt) or the Match account is gone. */
export const assignmentClosable = (matchExists: boolean, receiptExists: boolean) => receiptExists || !matchExists;

/**
 * The daily janitor: Tesoro's own rent and Listings. One run reads what is due, sends it and exits (a timer starts it
 * once a day). Four independent parts; a part with nothing due does nothing, and one that throws does not stop the others.
 * Every scan goes through the sliced V2 lister in `deps.list`.
 */

export const PARTS = ["receipts", "pairs", "assignments", "listings"] as const;
export type PartName = (typeof PARTS)[number];

export interface PartReport {
  name: PartName;
  actions: number;
  /** Why the part did nothing, or something worth reading in the log. */
  note?: string;
  error?: string;
}

export interface JanitorReport {
  parts: PartReport[];
  /** Things a person should hear about (a Listing was refreshed or lost). */
  alerts: { key: string; title: string; detail: string }[];
}

/** One Game's Assignments: the Matches that have one, and the close. */
export interface AssignmentSource {
  label: string;
  /** Matches that have an Assignment account (a sliced scan of the Game's program). */
  matches(): Promise<PublicKey[]>;
  close(match: PublicKey): Promise<string>;
}

export interface JanitorDeps extends SweepDeps {
  assignments: AssignmentSource[];
  /** The slot each Game's program was last deployed in (bytes 4..12 of its ProgramData: a sliced read); null when unreadable. */
  deploySlots(games: PublicKey[]): Promise<(bigint | null)[]>;
}

const PER_RUN = 300;

type Alerts = JanitorReport["alerts"];
type Part = (ctx: Ctx, d: JanitorDeps, alerts: Alerts) => Promise<Pick<PartReport, "actions" | "note">>;

const receipts: Part = async (ctx, d) => {
  const r = await closeOldReceipts(ctx, d, "janitor", PER_RUN);
  return { actions: r.actions, note: r.due ? undefined : "no receipt due" };
};

const pairs: Part = async (ctx, d) => {
  const r = await closeOldPairs(ctx, d, "janitor", PER_RUN);
  return { actions: r.actions, note: r.due ? undefined : "no pair record due" };
};

/** The backstop for Assignments `finalize` did not close: their Match was refunded by tesoro_core directly, or predates that upgrade. */
const assignments: Part = async (ctx, d) => {
  let actions = 0;
  let closable = 0;
  for (const src of d.assignments) {
    const matches = await src.matches();
    for (const batch of groupsOf(matches, 100)) {
      const [live, receipts] = await Promise.all([d.read.many(batch), d.read.many(batch.map(settledPda))]);
      for (let i = 0; i < batch.length; i++) {
        if (!assignmentClosable(!!live[i], !!receipts[i])) continue;
        closable++;
        if (closable > PER_RUN) return { actions };
        actions += +(await act(ctx, "janitor", `${src.label} ${shortKey(batch[i])}`, "close_assignment (its Match is settled or gone)", () => src.close(batch[i]), CLEAN_UP)).ok;
      }
    }
  }
  return { actions, note: closable ? undefined : "no spent Assignment" };
};

const listings: Part = async (ctx, d, alerts) => {
  const reports = await recordBuilds(ctx, d, "janitor");
  if (!reports.length) return { actions: 0, note: "no registered Game" };
  for (const r of reports) {
    const alert = buildAlert(r);
    if (alert) alerts.push(alert);
  }
  const actions = reports.filter((r) => r.outcome === "extended" || r.outcome === "upgraded").length;
  return { actions, note: actions ? undefined : "every Game's build recorded" };
};

const IMPL: Record<PartName, Part> = { receipts, pairs, assignments, listings };

/** Runs the parts in order; a part that throws is reported and the rest still run. */
export async function janitor(ctx: Ctx, d: JanitorDeps, only: readonly PartName[] = PARTS): Promise<JanitorReport> {
  const report: JanitorReport = { parts: [], alerts: [] };
  for (const name of PARTS.filter((p) => only.includes(p))) {
    try {
      const r = await IMPL[name](ctx, d, report.alerts);
      report.parts.push({ name, ...r });
    } catch (e) {
      report.parts.push({ name, actions: 0, error: String((e as Error).message ?? e).split("\n")[0].slice(0, 200) });
    }
  }
  return report;
}
