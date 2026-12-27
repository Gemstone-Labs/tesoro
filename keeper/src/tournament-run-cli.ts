import { join } from "node:path";
import { Connection } from "@solana/web3.js";
import { Budget, log, type Ctx } from "./act.ts";
import { endRun, fileAlertBox } from "./alert-box.ts";
import { postAlert } from "./alerts.ts";
import { KEEPER_CLI_FLAGS, exitOnUnknownFlag } from "./cli-args.ts";
import { meter } from "./credits.ts";
import { loadPayer, settings } from "./env.ts";
import { heartbeatFrom, HEARTBEAT_ENV } from "./heartbeat.ts";
import { historyRpc, stateDir } from "./history.ts";
import { buildRuntime, clusterNow, newConnection, solanaFetch } from "./runtime.ts";
import { drawLimits, fileAskMemo, realTournamentDeps, realTournamentHistory, TOURNAMENT_UNIT, tournamentRun } from "./tournament-run.ts";
import { requireUnit } from "./unit.ts";

/**
 * The Tournament run, started by a systemd timer every minute: opens the next Tournament when the latest has ended, then
 * takes every Tournament as far as the chain allows now (seal, draw, prizes, rollover, closes; see tournament-run.ts), then
 * exits. `--dry-run` prints what it would send and sends nothing.
 */
const USAGE = "Usage: tournament-run-cli [--dry-run] [--rpc <url>] [--gpa-rpc <url>]\n  --dry-run  print what would be sent, send nothing";

async function main() {
  exitOnUnknownFlag(process.argv.slice(2), KEEPER_CLI_FLAGS, USAGE);
  if (!process.argv.includes("--dry-run")) requireUnit(TOURNAMENT_UNIT, "the Tournament run");
  const heartbeat = heartbeatFrom(HEARTBEAT_ENV.tournament);
  const s = settings();
  const [base, secret] = [process.env.NOTIFY_URL, process.env.NOTIFY_SECRET];
  const box = fileAlertBox(join(stateDir(), "tournament-alerts.json"));
  const machineNow = () => Math.floor(Date.now() / 1000);
  let error: unknown = null;
  try {
    const conn = newConnection(s.rpc, s.gpaRpc);
    const payer = await loadPayer(conn, s, (m) => log("wallet", "-", m), new Connection(s.gpaRpc, { fetch: solanaFetch }));
    const ctx: Ctx = { ...buildRuntime(s, conn, payer), budget: new Budget(s.hourlyCapLamports) };
    ctx.now = await clusterNow(conn);
    ctx.budget.observe(await conn.getBalance(payer.publicKey));
    const alert = async (key: string, title: string, detail: string) => {
      const mailed = Boolean(base && secret);
      let isNew = true;
      try {
        if (!s.dryRun && mailed) isNew = box.put({ key, title, detail }, machineNow());
      } finally {
        if (isNew) log("tournament", "-", `ALERT ${title}: ${detail}`);
      }
      return mailed;
    };
    const db = historyRpc();
    if (!db) log("tournament", "-", "no SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY: no Tournament history, and no TXP record is closed");
    const history = db ? realTournamentHistory(conn, db, (m) => log("tournament", "-", m)) : undefined;
    const deps = realTournamentDeps(ctx, { memo: fileAskMemo(join(stateDir(), "tournament-asks.json")), limits: drawLimits(), alert, history });
    const sent = await meter.inJob("tournament-run", () => tournamentRun(ctx, deps));
    log("tournament", "-", `${s.dryRun ? "DRY-RUN " : ""}${sent} transaction(s) sent`);
  } catch (e) {
    error = e;
  }
  for (const line of meter.report()) log("credits", "-", line.replace(/^credits /, ""));
  if (!s.dryRun) {
    // What an earlier run could not post goes out too.
    const send = async () => (base && secret ? box.send((a, timeoutMs) => postAlert(base, secret, { kind: "alert", ...a, source: "tournament-run" }, fetch, timeoutMs), machineNow()) : 0);
    error = await endRun(error, send, heartbeat);
  }
  if (error) throw error;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
