import { log } from "./act.ts";
import { sweepAlertPoster } from "./alerts.ts";
import { ALERT_BUDGET_MS, safetySweep, type SweepDeps, type SweepReport, type SweepStore } from "./safety-sweep.ts";

/**
 * One safety sweep as the CLI runs it: the sweep with its alerts posted to NOTIFY_URL (stuck Matches, the Games' builds,
 * Matches the database missed), then the run's log lines. The sweep saves its state before it posts and gives all posts
 * together `SWEEP_ALERT_BUDGET_SECS` (45 s unless set), so an endpoint that hangs cannot hold the run past its unit's limit;
 * what was not taken stays in the state file for the next run.
 */
export async function runSweep(deps: SweepDeps, store: SweepStore, o: { now: number; dryRun: boolean; full: boolean }, env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch): Promise<SweepReport> {
  const base = env.NOTIFY_URL;
  const secret = env.NOTIFY_SECRET;
  const notify = base && secret ? sweepAlertPoster(base, secret, fetchFn) : undefined;
  const secs = Number(env.SWEEP_ALERT_BUDGET_SECS);
  const notifyBudgetMs = Number.isFinite(secs) && secs > 0 ? secs * 1000 : ALERT_BUDGET_MS;
  const report = await safetySweep(deps, store, { ...o, notify, notifyBudgetMs });
  for (const f of report.listings) log("sweep", "-", `${f.level} ${f.message}`);
  for (const c of report.candidates) log("sweep", c.address.toBase58(), `${o.dryRun ? "DRY-RUN " : ""}candidate ${c.case}: ${c.action} (known ${c.ageSecs}s)`);
  for (const a of report.alerts) log("sweep", "-", `ALERT ${a}`);
  for (const a of report.buildAlerts) log("sweep", "-", `ALERT ${a.title}: ${a.detail}`);
  for (const m of report.dbMisses) log("sweep", m, "ALERT the full scan found a Match the database did not know (a dropped webhook delivery?)");
  if (report.undelivered) log("sweep", "-", `ALERT ${report.undelivered} alert(s) did not reach the app: kept, posted again on the next run`);
  return report;
}
