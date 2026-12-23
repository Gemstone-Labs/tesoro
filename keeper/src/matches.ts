import { PublicKey } from "@solana/web3.js";
import { BLOCK_PUZZLE_PROGRAM_ID } from "../../app/src/games/block-puzzle/chain.ts";
import { TRADING_DUEL_PROGRAM_ID } from "../../app/src/games/trading-duel/chain.ts";
import { HOLDEM_PROGRAM_ID } from "../../app/src/games/holdem/chain.ts";
import { holdem } from "./holdem.ts";
import { shortKey } from "./env.ts";
import { act, log, type Ctx } from "./act.ts";
import { blockBurst } from "./burst.ts";
import { tradingDuel } from "./duel.ts";
import { vanguard } from "./vanguard.ts";
import { VANGUARD_PROGRAM_ID } from "../../app/src/games/vanguard/chain.ts";
import { pk } from "./runtime.ts";
import { keyOf, matchAddress, matchLabel, matchRefOf } from "./kit.ts";
import type { SchedMatch } from "./scheduler.ts";
import { matchBuild, realBuildDeps, recordBuilds } from "./build.ts";
import { closeMatchIx, refundMatchIx } from "./core-ix.ts";
import { sendIxs } from "./send.ts";


/** A decoded Match's stage: `open`, `active` or `closed` (the settle or refund ran; only `close_match` is left). */
export const stageOf = (account: { inner: { stage: object } }): "open" | "active" | "closed" => Object.keys(account.inner.stage)[0] as "open" | "active" | "closed";

type MatchRow = { publicKey: PublicKey; account: { inner: SchedMatch["inner"] & { deploySlot: { toString(): string } }; payer: PublicKey; listingEpoch: number } };
let scanned: { now: number; all: MatchRow[] } | null = null;

/** Every tesoro_core Match. The table scheduler and the Match job run in one pass: the second one reuses the first one's scan. */
async function allMatches(ctx: Ctx, fresh = false): Promise<MatchRow[]> {
  if (!fresh && scanned && scanned.now === ctx.now) return scanned.all;
  if (fresh) (ctx.conn as { forgetLists?: () => void }).forgetLists?.();
  const rows: MatchRow[] = await ctx.core.account.matchState.all();
  const all = rows.filter(({ publicKey, account }) => matchAddress(matchRefOf(account.inner.id)).equals(publicKey));
  scanned = { now: ctx.now, all };
  return all;
}

/** The Matches as the table scheduler reads them. */
export async function scanMatches(ctx: Ctx, opts: { fresh?: boolean } = {}): Promise<SchedMatch[]> {
  return (await allMatches(ctx, opts.fresh)).map(({ publicKey, account }) => ({ address: publicKey, inner: account.inner, stage: stageOf(account) }));
}

/**
 * Job 1: Match hygiene for every Match in tesoro_core. Returns the number of actions taken. `only` limits it to one Game's
 * Matches (the fast lane runs it for Block Burst alone; the other Games' timings were set for the full pass).
 * A Match is Open, Active or Closed. A settle or refund closes it in one instruction, so a Closed Match only needs
 * `close_match` (anyone; the rent goes back to whoever paid it).
 */
export async function matchHygiene(ctx: Ctx, only?: PublicKey): Promise<number> {
  const all = (await allMatches(ctx)).filter(({ account }) => !only || pk(account.inner.game).equals(only));
  // The keeper's one build path: the Games' records are brought up to date before any handler sends a result.
  const builds = new Map((await recordBuilds(ctx, realBuildDeps(ctx), "match")).map((r) => [r.build.game.toBase58(), r.build]));
  let actions = 0;
  let live = 0;
  let closed = 0;
  for (const { publicKey, account } of all) {
    const st = stageOf(account);
    const ref = matchRefOf(account.inner.id);
    const subject = `match=${matchLabel(ref)}`;
    if (st === "closed") {
      closed++;
      actions += +(await act(ctx, "match", subject, "close_match (the Match is settled or refunded)", async () =>
        sendIxs(ctx.conn, ctx.payer, [closeMatchIx({ caller: ctx.payer.publicKey, matchState: publicKey, matchPayer: keyOf(account.payer) })], { units: 100_000 }),
      )).ok;
      continue;
    }
    live++;
    // Every Game addresses its tables by the Match's own address.
    const id = publicKey;
    const game = pk(account.inner.game);
    const known = builds.get(game.toBase58());
    const build = known ? matchBuild(known, { slot: BigInt(account.inner.deploySlot.toString()), number: account.listingEpoch }) : "same";
    // The handler still runs: its refunds do not read the build. Only a result waits for the refresh.
    if (build === "not-recorded") log("match", subject, "WARN its Game's build is not recorded (refresh_listing has not gone through): core refuses a result until it is");
    try {
      if (build === "changed") {
        // Core accepts no result on other code than the Match opened under: the refund, which anyone may send, ends it.
        actions += +(await act(ctx, "match", subject, "refund_match (its Game was upgraded)", async () => {
          const ix = await refundMatchIx(ctx.conn, { caller: ctx.payer.publicKey, payer: ctx.payer.publicKey, matchState: publicKey });
          return ix ? sendIxs(ctx.conn, ctx.payer, [ix], { units: 300_000 }) : "";
        })).ok;
      } else if (game.equals(BLOCK_PUZZLE_PROGRAM_ID)) actions += await blockBurst(ctx, id, account.inner, st, subject);
      else if (game.equals(HOLDEM_PROGRAM_ID)) actions += await holdem(ctx, id, account.inner, st, subject);
      else if (game.equals(TRADING_DUEL_PROGRAM_ID)) actions += await tradingDuel(ctx, id, account.inner, st, subject);
      else if (game.equals(VANGUARD_PROGRAM_ID)) actions += await vanguard(ctx, id, account.inner, st, subject);
      else log("match", subject, `SKIP unknown game ${shortKey(game)}`);
    } catch (e) {
      log("match", subject, `ERROR ${String((e as Error).message ?? e).split("\n")[0].slice(0, 200)}`);
    }
  }
  log("match", "-", `scanned ${all.length} Matches, ${live} not closed, ${closed} closed, ${actions} action(s)`);
  return actions;
}
