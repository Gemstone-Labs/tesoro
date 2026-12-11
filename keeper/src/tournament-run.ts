import type { Connection, TransactionInstruction } from "@solana/web3.js";
import { openTournamentIx, MAX_OPENS_PER_TX } from "../../app/src/lib/chain/core/ix.ts";
import { readCore } from "../../app/src/lib/chain/core/state.ts";
import { tournamentsToOpen } from "../../app/src/lib/chain/core/tournament.ts";
import { act, log, type Ctx } from "./act.ts";
import { sendIxs } from "./send.ts";

/**
 * The Tournament run (spec "Keeper"): stateless, every step reads the chain, every step is permissionless. Anyone can send
 * the same steps, so the keeper is a convenience and not a trust point. This file has the first step, `open_tournament`:
 * purchases go to the latest Tournament's Pool while it sells and settles credit it while it takes TXP, so when the
 * latest has ended the next one must exist. (A purchase or a public settle that finds none opens it itself, in its own
 * transaction; the run keeps that from being the Player's cost.)
 */

export interface TournamentDeps {
  read(): Promise<Awaited<ReturnType<typeof readCore>>>;
  send(ixs: TransactionInstruction[]): Promise<string>;
}

export const realTournamentDeps = (ctx: Ctx): TournamentDeps => ({
  read: () => readCore(ctx.conn as Pick<Connection, "getMultipleAccountsInfo">),
  send: (ixs) => sendIxs(ctx.conn, ctx.payer, ixs, { units: 100_000 + 100_000 * ixs.length }),
});

/** The Tournament numbers still to open now, oldest first: the one that sells is the one that must exist. */
export function missedTournaments(core: Awaited<ReturnType<typeof readCore>>, now: number): bigint[] {
  if (!core.config) return [];
  return tournamentsToOpen(core.tournament, core.config, now, "sells");
}

/** Opens every Tournament that is due (at most `MAX_OPENS_PER_TX` per transaction). Returns the number of transactions sent. */
export async function openTournaments(ctx: Pick<Ctx, "settings" | "budget" | "conn" | "payer" | "now">, d: TournamentDeps): Promise<number> {
  const core = await d.read();
  if (!core.config) {
    log("tournament", "-", "tesoro_core has no Config on this cluster: nothing to open");
    return 0;
  }
  const due = missedTournaments(core, ctx.now);
  if (!due.length) return 0;
  let sent = 0;
  for (let i = 0; i < due.length; i += MAX_OPENS_PER_TX) {
    const chunk = due.slice(i, i + MAX_OPENS_PER_TX);
    const r = await act(ctx, "tournament", `n=${chunk.join(",")}`, `open_tournament x${chunk.length}`, () => d.send(chunk.map((n) => openTournamentIx(n, ctx.payer.publicKey, core.config!))));
    if (!r.ok) break;
    sent += +(r.detail !== "dry-run");
  }
  return sent;
}

