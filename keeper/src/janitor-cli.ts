import { Connection } from "@solana/web3.js";
import { log, type Ctx } from "./act.ts";
import { jobAlerts } from "./alert-box.ts";
import { postAlert } from "./alerts.ts";
import { KEEPER_CLI_FLAGS, exitOnUnknownFlag } from "./cli-args.ts";
import { meter } from "./credits.ts";
import { loadPayer, settings } from "./env.ts";
import { heartbeatFrom, HEARTBEAT_ENV } from "./heartbeat.ts";
import { janitor, PARTS, type PartName } from "./janitor.ts";
import { realJanitorDeps } from "./janitor-chain.ts";
import { buildRuntime, clusterNow, newConnection, solanaFetch } from "./runtime.ts";
import { jobBudget } from "./spend.ts";

/**
 * The daily janitor, started by a systemd timer. Closes old receipts, old pair counters and
 * spent Assignments and refreshes broken Listings (see janitor.ts), then exits: 0 when every
 * part ran, 1 when one failed (the unit shows as failed, which is what the alert watches).
 * `--dry-run` prints what it would do and sends nothing. `--only receipts,pairs` runs just those parts.
 */
const USAGE = `Usage: janitor-cli [--dry-run] [--only=${PARTS.join(",")}] [--rpc <url>] [--gpa-rpc <url>]\n  --dry-run  print what would be done, send nothing`;

async function main() {
  const argv = process.argv.slice(2);
  // `--only=a,b` is one argument; the shared flag check reads `--only a,b`.
  exitOnUnknownFlag(argv.flatMap((a) => (a.startsWith("--only=") ? ["--only", a.slice(7)] : [a])), { ...KEEPER_CLI_FLAGS, valued: [...KEEPER_CLI_FLAGS.valued, "only"] }, USAGE);
  const heartbeat = heartbeatFrom(HEARTBEAT_ENV.janitor);
  const s = settings();
  try {
    await run(argv, s, heartbeat);
  } catch (e) {
    if (!s.dryRun) await heartbeat.ping("fail");
    throw e;
  }
}

async function run(argv: string[], s: ReturnType<typeof settings>, heartbeat: ReturnType<typeof heartbeatFrom>) {
  const only = (argv.find((a) => a.startsWith("--only="))?.slice(7) ?? "").split(",").filter(Boolean);
  const bad = only.filter((p) => !(PARTS as readonly string[]).includes(p));
  if (bad.length) throw new Error(`unknown part(s) ${bad.join(",")}: ${PARTS.join(", ")}`);
  const conn = newConnection(s.rpc, s.gpaRpc);
  const payer = await loadPayer(conn, s, (m) => log("wallet", "-", m), new Connection(s.gpaRpc, { fetch: solanaFetch }));
  const { alert, flush } = jobAlerts("janitor-spend", s.dryRun);
  const ctx: Ctx = { ...buildRuntime(s, conn, payer), budget: jobBudget(s, conn, payer.publicKey, alert) };
  ctx.now = await clusterNow(conn);
  const report = await meter.inJob("janitor", () => janitor(ctx, realJanitorDeps(ctx), only.length ? (only as PartName[]) : PARTS));
  for (const p of report.parts) log("janitor", p.name, `${p.error ? `ERROR ${p.error}` : `${p.actions} action(s)`}${p.note ? ` (${p.note})` : ""}`);
  const base = process.env.NOTIFY_URL;
  const secret = process.env.NOTIFY_SECRET;
  for (const a of report.alerts) {
    log("janitor", "-", `ALERT ${a.title}: ${a.detail}`);
    if (base && secret && !s.dryRun) await postAlert(base, secret, { kind: "alert", key: a.key, title: a.title, detail: a.detail, source: "janitor" });
  }
  for (const line of meter.report()) log("credits", "-", line.replace(/^credits /, ""));
  const failed = report.parts.some((p) => p.error);
  const told = s.dryRun || (await heartbeat.ping((await flush()) || failed ? "fail" : "ok"));
  process.exit(failed || !told ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
