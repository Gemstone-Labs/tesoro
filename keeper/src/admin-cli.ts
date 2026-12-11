import { Connection } from "@solana/web3.js";
import { Budget, log, type Ctx } from "./act.ts";
import { ADMIN_COMMANDS, ADMIN_FLAGS, assertExpectedCluster, parseAdminArgv, runAdmin, type AdminSteps } from "./admin.ts";
import { exitOnUnknownFlag, parseArgs } from "./cli-args.ts";
import { meter } from "./credits.ts";
import { loadPayer, settings } from "./env.ts";
import { buildRuntime, clusterNow, newConnection, solanaFetch } from "./runtime.ts";
import { gameSettings, newGameState, runGame, schedulerSettings, type GameId } from "./scheduler.ts";
import { ADAPTERS } from "./scheduler-games.ts";

/**
 * The by-hand jobs that no loop runs. One command per run; `--dry-run` shows what would be sent and sends and saves nothing.
 * Every command needs `--cluster` (it must match TESORO_CLUSTER) and the key the step signs with (KEEPER_KEYPAIR or
 * KEEPER_SECRET_KEY; for `fill` the Economy's fill_keeper, for the table commands the Games' TableConfig operator).
 */
const USAGE = `Usage: admin-cli <${ADMIN_COMMANDS.join("|")}> --cluster test|mainnet [--dry-run] [--rpc <url>] [--gpa-rpc <url>] [flags]
  tables   make the Sponsor, Fuel and tables of each Game up to the pool size (--game <id> for one, --size <n> to override KEEPER_<G>_TABLE_CAP, --passes <n>)
  refill   refill each Game's Sponsor from its Fuel when it is under the floor
  --dry-run  print what would be done, send and save nothing`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function gamesOf(want: string | undefined) {
  const ids = ADAPTERS.map((a) => a.id);
  if (want && !ids.includes(want as GameId)) throw new Error(`--game ${want}: expected ${ids.join(" | ")}`);
  return ADAPTERS.filter((a) => !want || a.id === want);
}

/** The real step of each command, built from the keeper's own job code. */
export function adminSteps(ctx: Ctx, a: ReturnType<typeof parseArgs>): AdminSteps {
  const games = gamesOf(a.value("game"));
  const slice = (only: "setup" | "refill", size?: number) => async () => {
    let actions = 0;
    for (const g of games) {
      const base = gameSettings(g.id as GameId, g.env);
      const set = only === "setup" ? { ...base, cap: size ?? base.cap, min: size ?? base.cap, spare: 0 } : base;
      actions += await runGame(ctx, g, set, [], newGameState(), { settings: { ...schedulerSettings(), assign: false }, only });
    }
    return actions;
  };
  const size = a.value("size");
  return {
    tables: slice("setup", size ? Number(size) : undefined),
    refill: slice("refill"),
  };
}

async function main() {
  const argv = process.argv.slice(2);
  let parsed;
  try {
    parsed = parseAdminArgv(argv);
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    process.exit(2);
  }
  exitOnUnknownFlag(parsed.rest, ADMIN_FLAGS, USAGE);
  const a = parseArgs(parsed.rest, ["dry-run"]);
  assertExpectedCluster(a.value("cluster"));
  const s = settings(parsed.rest);
  const conn = newConnection(s.rpc, s.gpaRpc);
  const payer = await loadPayer(conn, s, (m) => log("wallet", "-", m), new Connection(s.gpaRpc, { fetch: solanaFetch }));
  const ctx: Ctx = { ...buildRuntime(s, conn, payer), budget: new Budget(s.hourlyCapLamports) };
  ctx.now = await clusterNow(conn);
  ctx.budget.observe(await conn.getBalance(payer.publicKey));
  const actions = await meter.inJob(`admin-${parsed.command}`, () =>
    runAdmin(parsed.command, { dryRun: s.dryRun, passes: Number(a.value("passes") ?? 30), pause: () => sleep(2000) }, adminSteps(ctx, a)),
  );
  log("admin", parsed.command, `${s.dryRun ? "DRY-RUN " : ""}${actions} action(s) in the last pass`);
  for (const line of meter.report()) log("credits", "-", line.replace(/^credits /, ""));
  process.exit(0);
}

main().catch((e) => {
  console.error(String((e as Error).message ?? e));
  process.exit(1);
});
