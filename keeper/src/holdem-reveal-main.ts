import { join } from "node:path";
import { log } from "./act.ts";
import { keeperCluster } from "./cluster.ts";
import { meter } from "./credits.ts";
import { KEEPER_CLI_FLAGS, exitOnUnknownFlag } from "./cli-args.ts";
import { settings } from "./env.ts";
import { heartbeatFrom, HEARTBEAT_ENV } from "./heartbeat.ts";
import { claimTimeoutsOn, configSource, fileRevealStore, realRevealDeps, reportHealthy, revealContext, revealRun, type RevealState } from "./holdem-reveal.ts";
import { newConnection } from "./runtime.ts";
import { stateDir } from "./history.ts";
import { fileSessionStore, readOnly } from "./tee-session.ts";

const USAGE = "Usage: holdem-reveal-cli [--dry-run] [--once] [--rpc <url>] [--gpa-rpc <url>]\n  --dry-run  print the steps that are due; send nothing and write nothing";

/** The systemd unit real runs happen in (keeper/deploy). */
export const REVEAL_UNIT = "tesoro-holdem-reveal.service";
/** Whether a process with this `/proc/self/cgroup` runs inside that unit. */
export const inRevealUnit = (cgroup: string) => cgroup.split("\n").some((line) => line.trim().endsWith(`/${REVEAL_UNIT}`));

/** One run of the job. Returns the exit code. holdem-reveal-cli.ts decides whether a real run may start here. */
export async function revealMain(): Promise<number> {
  exitOnUnknownFlag(process.argv.slice(2), KEEPER_CLI_FLAGS, USAGE);
  const s = settings();
  const heartbeat = heartbeatFrom(HEARTBEAT_ENV.reveal);
  const store = fileRevealStore(join(stateDir(), "holdem-reveal.json"));
  let code = 1;
  try {
    const session = fileSessionStore(join(stateDir(), "tee-session.json"), (line) => log("reveal", "-", `WARN ${line}`));
    const ctx = revealContext(s, newConnection(s.rpc, s.gpaRpc), s.dryRun ? readOnly(session) : session);
    ctx.now = Math.floor(Date.now() / 1000);
    const source = configSource(keeperCluster().solana.genesisHash, s.rpc);
    const report = await meter.inJob("holdem-reveal", () => revealRun(realRevealDeps(ctx), store.load(), { now: ctx.now, dryRun: s.dryRun, claimTimeouts: claimTimeoutsOn(), source }));
    if (!s.dryRun) store.save(report.state);
    log("reveal", "-", `generation ${report.generation}, TableConfig ${report.config.from === "base" ? "read from base in this run" : `remembered, read ${report.config.ageSecs}s ago`}`);
    log(
      "reveal",
      "-",
      `read ${report.tables} address(es), ${report.absent} empty, ${report.unreadable.length} unreadable: ${report.revealed.length} revealed, ${report.claimed.length} timeout(s) claimed, ${report.committed.length} committed, ${report.failed.length} failed, ${report.deferred.length} not reached, ${report.stuck.length} stuck`,
    );
    for (const line of meter.report()) log("credits", "-", line.replace(/^credits /, ""));
    code = reportHealthy(report) ? 0 : 1;
  } catch (e) {
    // A run that could not read the tables keeps what it knew (the open steps and their counts).
    const kept = (e as { state?: RevealState }).state;
    if (kept && !s.dryRun) store.save(kept);
    console.error(e);
  }
  if (!s.dryRun) await heartbeat.ping(code === 0 ? "ok" : "fail");
  return code;
}
