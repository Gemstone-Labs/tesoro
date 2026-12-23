import { PublicKey, type Keypair } from "@solana/web3.js";
import { clearRaised, raise } from "./alerts.ts";
import type { Ctx } from "./act.ts";
import { buildAlert, recordBuilds } from "./build.ts";
import { programDataOf } from "./kit.ts";
import { connLister, type Lister } from "./lists.ts";
import { sendIxs, type SendOpts } from "./send.ts";
import { connReader, type Reader } from "./reader.ts";
import { closeOldPairs, closeOldReceipts } from "./reclaim.ts";
import { simulate } from "./tee.ts";

const PER_PASS = 30;

export interface SweepDeps {
  list: Lister;
  read: Reader;
  send(ixs: Parameters<typeof sendIxs>[2], opts: SendOpts): Promise<string>;
  simulate(ixs: Parameters<typeof sendIxs>[2]): Promise<string | null>;
}

export const realSweepDeps = (ctx: Ctx): SweepDeps => ({
  list: connLister(ctx.conn),
  read: connReader(ctx.conn),
  send: (ixs, opts) => sendIxs(ctx.conn, ctx.payer, ixs, opts),
  simulate: (ixs) => simulate(ctx.conn, ctx.payer, ixs),
});

/** Job: closes receipts older than 14 days and pair counters whose 24 h window ended, so their rent comes back. */
export async function sweepJob(ctx: Ctx, d: SweepDeps = realSweepDeps(ctx)): Promise<number> {
  return (await closeOldReceipts(ctx, d, "sweep", PER_PASS)).actions + (await closeOldPairs(ctx, d, "sweep", PER_PASS)).actions;
}

// ---- Build upkeep --------------------------------------------------------------------------------------------------

/** The slot an upgradeable program was last deployed in: bytes 4..12 of its ProgramData account. */
export const deploySlotOf = (programData: Uint8Array) => Buffer.from(programData.buffer, programData.byteOffset, programData.byteLength).readBigUInt64LE(4);

/**
 * Job: build upkeep. Every registered Game whose record is behind its program gets `refresh_listing` through the keeper's one
 * build path (`recordBuilds`). An extension leaves the Game as it was; an upgrade is recorded as a new build, unlisted, and
 * an alert goes to the admin until `list_game` approves the new code.
 */
export async function listingJob(ctx: Ctx, d: SweepDeps = realSweepDeps(ctx)): Promise<number> {
  const deploySlots = async (games: PublicKey[]) => (await d.read.many(games.map(programDataOf))).map((info) => (info ? deploySlotOf(info.data) : null));
  let actions = 0;
  for (const r of await recordBuilds(ctx, { ...d, deploySlots }, "listing")) {
    const key = `listing:${r.build.game.toBase58()}`;
    const alert = buildAlert(r);
    if (r.outcome === "upgraded" && alert) raise(alert);
    else if (r.outcome === "extended" || (r.outcome === "current" && ctx.now < r.build.listedUntil)) clearRaised(key);
    actions += +(r.outcome === "extended" || r.outcome === "upgraded");
  }
  return actions;
}

export type { Keypair };
