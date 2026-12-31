import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { gameOfProgram } from "../../app/src/lib/chain/games.ts";
import type { Rpc } from "../../app/src/server/history/rpc.ts";
import { log, type Ctx } from "./act.ts";
import { historyRpc } from "./history.ts";
import { repairPool, type Deps, type GameAdapter, type PoolTable, type SchedMatch } from "./scheduler.ts";

/**
 * Publishes what a rollup read showed to `table_pool` (migrations 0021 and 0023): the tables able to take a Match, with their live
 * epoch, read at `readAtMs`. The sponsor server keeps the pool between reads (it claims a table when it assigns a Match and the
 * history frees it when the Match settles); this read corrects any drift. Only the keeper can read a table's live epoch.
 */
export const poolPublisher = (rpc: Rpc) => async (a: GameAdapter, tables: PoolTable[], readAtMs: number): Promise<void> => {
  const game = gameOfProgram(new PublicKey(a.programId));
  if (!game) return;
  await rpc("publish_table_pool", { p_game: game, p_tables: tables.map((t) => ({ generation: t.generation, index: t.index, epoch: String(t.epoch) })), p_read_at: new Date(readAtMs).toISOString() });
};

/** The publisher named by the environment (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY), or undefined when no database is configured. */
export function poolPublisherFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const rpc = historyRpc(env);
  return rpc ? poolPublisher(rpc) : undefined;
}

/**
 * How long a Game's pool is kept while its tables cannot be read. The monitor is told from the first failed run. Keeping it is the
 * smaller harm: the server knows every table it gave out, and one it is wrong about costs two Players a wait and a refund once, then
 * leaves the pool (`free_table`). An empty pool costs every Match that.
 */
export const KEPT_POOL_SECS = 6 * 3600;

/** When each Game's pool was last repaired (Unix seconds), by `GameAdapter.label`. */
export type RepairedAt = Record<string, number>;
export const fileRepairedAt = (path: string) => ({
  load: (): RepairedAt => {
    try {
      return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as RepairedAt) : {};
    } catch {
      return {};
    }
  },
  save: (at: RepairedAt) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, JSON.stringify(at));
    renameSync(`${path}.tmp`, path);
  },
});

/** Repairs every Game's pool, one Game's failure never stopping the next. Returns the Games whose tables could not be read or published. */
export async function repairPools(ctx: Ctx, adapters: GameAdapter[], matches: SchedMatch[], publish: NonNullable<Deps["publishPool"]>, store: ReturnType<typeof fileRepairedAt>): Promise<string[]> {
  const failed: string[] = [];
  const at = store.load();
  for (const a of adapters) {
    // A Game never repaired here counts from now.
    const last = (at[a.label] ??= ctx.now);
    try {
      const n = await repairPool(ctx, a, matches, publish, ctx.now - last >= KEPT_POOL_SECS);
      at[a.label] = ctx.now;
      log("pool", a.label, n === null ? "skipped (no tables)" : `${n} table(s) free`);
    } catch (e) {
      failed.push(a.label);
      log("pool", a.label, `ERROR ${String((e as Error).message ?? e).split("\n")[0].slice(0, 200)} (last repaired ${Math.round((ctx.now - last) / 60)} min ago)`);
    }
    // Saved after each Game: the unit's time limit may end the run in the next one.
    if (!ctx.settings.dryRun) store.save(at);
  }
  return failed;
}
