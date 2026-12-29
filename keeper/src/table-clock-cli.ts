import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { log } from "./act.ts";
import { KEEPER_CLI_FLAGS, exitOnUnknownFlag } from "./cli-args.ts";
import { keeperCluster } from "./cluster.ts";
import { meter } from "./credits.ts";
import { settings } from "./env.ts";
import { HEARTBEAT_ENV, heartbeatFrom } from "./heartbeat.ts";
import { stateDir } from "./history.ts";
import { configSource, revealContext } from "./holdem-reveal.ts";
import { newConnection } from "./runtime.ts";
import { clockHealthy, clockRun, emptyClockState, realClockGames, type ClockState } from "./table-clock.ts";
import { fileSessionStore, readOnly } from "./tee-session.ts";
import { requireUnit } from "./unit.ts";

const USAGE = "Usage: table-clock-cli [--dry-run] [--once] [--rpc <url>] [--gpa-rpc <url>]\n  --dry-run  print the steps that are due; send nothing and write nothing";

/**
 * The table clock job (see table-clock.ts), started every minute by keeper/deploy/tesoro-table-clock.timer. Exits 1 when a
 * step stayed open for three runs, or a Game or a table could not be read.
 */
async function main(): Promise<number> {
  exitOnUnknownFlag(process.argv.slice(2), KEEPER_CLI_FLAGS, USAGE);
  if (!process.argv.includes("--dry-run")) requireUnit("tesoro-table-clock.service", "the table clock job");
  const s = settings();
  const path = join(stateDir(), "table-clock.json");
  let code = 1;
  try {
    const session = fileSessionStore(join(stateDir(), "tee-session.json"), (line) => log("clock", "-", `WARN ${line}`));
    const ctx = revealContext(s, newConnection(s.rpc, s.gpaRpc), s.dryRun ? readOnly(session) : session);
    const source = configSource(keeperCluster().solana.genesisHash, s.rpc);
    const report = await meter.inJob("table-clock", () => clockRun(realClockGames(ctx), load(path), { now: Math.floor(Date.now() / 1000), dryRun: s.dryRun, source }));
    if (!s.dryRun) save(path, report.state);
    log("clock", "-", `${report.done.length} done, ${report.open.length} open, ${report.stuck.length} stuck, ${report.unread.length} not read`);
    for (const line of meter.report()) log("credits", "-", line.replace(/^credits /, ""));
    code = clockHealthy(report) ? 0 : 1;
  } catch (e) {
    console.error(e);
  }
  if (!s.dryRun && !(await heartbeatFrom(HEARTBEAT_ENV.clock).ping(code === 0 ? "ok" : "fail"))) code = 1;
  return code;
}

function load(path: string): ClockState {
  if (!existsSync(path)) return emptyClockState();
  try {
    return { ...emptyClockState(), ...JSON.parse(readFileSync(path, "utf8")) };
  } catch (e) {
    log("clock", "-", `WARN the state file ${path} is unreadable (${String(e)}); starting it afresh`);
    return emptyClockState();
  }
}

/** Written beside the file, then moved into place: a save that dies while writing leaves the last good state. */
function save(path: string, state: ClockState) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(state));
  renameSync(`${path}.tmp`, path);
}

process.exit(await main());
