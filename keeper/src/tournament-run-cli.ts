import { Connection } from "@solana/web3.js";
import { Budget, log, type Ctx } from "./act.ts";
import { KEEPER_CLI_FLAGS, exitOnUnknownFlag } from "./cli-args.ts";
import { meter } from "./credits.ts";
import { loadPayer, settings } from "./env.ts";
import { heartbeatFrom, HEARTBEAT_ENV } from "./heartbeat.ts";
import { buildRuntime, clusterNow, newConnection, solanaFetch } from "./runtime.ts";
import { openTournaments, realTournamentDeps } from "./tournament-run.ts";

/**
 * The Tournament run, started by a systemd timer every 5 minutes: opens the next Tournament when the latest has ended (see
 * tournament-run.ts), then exits. `--dry-run` prints what it would send and sends nothing.
 */
const USAGE = "Usage: tournament-run-cli [--dry-run] [--rpc <url>] [--gpa-rpc <url>]\n  --dry-run  print what would be sent, send nothing";

async function main() {
  exitOnUnknownFlag(process.argv.slice(2), KEEPER_CLI_FLAGS, USAGE);
  const heartbeat = heartbeatFrom(HEARTBEAT_ENV.tournament);
  const s = settings();
  try {
    const conn = newConnection(s.rpc, s.gpaRpc);
    const payer = await loadPayer(conn, s, (m) => log("wallet", "-", m), new Connection(s.gpaRpc, { fetch: solanaFetch }));
    const ctx: Ctx = { ...buildRuntime(s, conn, payer), budget: new Budget(s.hourlyCapLamports) };
    ctx.now = await clusterNow(conn);
    ctx.budget.observe(await conn.getBalance(payer.publicKey));
    const sent = await meter.inJob("tournament-run", () => openTournaments(ctx, realTournamentDeps(ctx)));
    log("tournament", "-", `${s.dryRun ? "DRY-RUN " : ""}${sent} open_tournament transaction(s) sent`);
    for (const line of meter.report()) log("credits", "-", line.replace(/^credits /, ""));
    if (!s.dryRun) await heartbeat.ping("ok");
  } catch (e) {
    if (!s.dryRun) await heartbeat.ping("fail");
    throw e;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
