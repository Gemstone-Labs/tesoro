import { matchKeyOf } from "./match-key";
import type { MatchRecord, MatchRunStartedRecord } from "./events";
import type { Rpc } from "./rpc";
import railcarIdl from "../../lib/chain/idl/railcar.json";
import { GEMA } from "../../lib/chain/core/money";

const RAILCAR_GAME = (railcarIdl as { address: string }).address;

/** What the keeper reads from the Game's own account (the Block Burst Session); core's records do not carry it. */
export interface MatchDetail {
  /** Block Burst only: [side A score, side B score]. */
  scores?: [number, number] | null;
}

export interface IngestContext {
  /** Required for immutable Source-line records. Confirmed forks must never enter this stream. */
  finalized?: boolean;
  signature?: string;
  slot?: number;
  /** The id the app uses for a Game program ("holdem", "trading-duel", ...); null for a program it does not know. */
  gameOf: (program: string) => string | null;
  /** Called once per Match with a start record, after its rows are written: the Match is over, so its table (if any) is free. */
  onMatchEnded?: (matchKey: string, ran: boolean) => Promise<unknown>;
  /** Called once per Match with a start record. */
  detail?: (matchKey: string) => MatchDetail | undefined;
}

type Party = { account: string; role: "player" | "backer"; side: 0 | 1; result: "won" | "lost" | "draw" | "no-show" | "refunded"; delta: number; delta_exact: string; backing_other: string | null; share_bps: number | null };

/**
 * Each side's Player with the result and Gema change (the spec's result table): a public win burns both entries (the winner
 * earns TXP instead), a private win moves the loser's entry to the winner, a draw and every refund move nothing.
 */
export function partiesOf(s: MatchRunStartedRecord): Party[] {
  const entry = BigInt(s.entryExact ?? s.entry);
  const players = [s.aPlayer, ...(s.bPlayer ? [s.bPlayer] : [])];
  return players.map((account, i) => {
    const seat = i as 0 | 1;
    const result: Party["result"] = s.kind === 0 ? (s.winnerSide === seat ? "won" : "lost") : s.kind === 2 ? "draw" : s.kind === 1 ? "no-show" : "refunded";
    const delta = result === "lost" ? -entry : result === "won" ? (s.challenge ? entry : -entry) : 0n;
    return { account, role: "player", side: seat, result, delta: Number(delta) / Number(GEMA), delta_exact: delta.toString(), backing_other: null, share_bps: null };
  });
}

/** The payload `ingest_match_event` takes for one record, with a stable id so a record is stored once however often it is read. */
export function payloadOf(r: MatchRecord, ctx: IngestContext): Record<string, unknown> {
  const base = { opener: r.opener, n: r.n.toString(), signature: ctx.signature ?? null, slot: ctx.slot ?? null, core_event: r.coreEvent ?? null, finalized: ctx.finalized === true };
  if (r.type === "seat-refund") {
    // No Match id on this event: the database finds the Match by its car.
    return { ...base, n: null, type: "seat-refund", event_id: `refund:${r.car}:${r.seat}`, car: r.car, seat: r.seat, player: r.player, gemas: r.gemas };
  }
  const id = matchKeyOf(r);
  switch (r.type) {
    case "start": {
      const d = ctx.detail?.(id);
      return {
        ...base,
        type: "start",
        paid_entry: true,
        event_id: `${id}:start`,
        game: ctx.gameOf(r.game) ?? r.game,
        entry: r.entry,
        entry_exact: r.entryExact ?? String(r.entry),
        fees_exact: r.feesExact ?? r.fees.map(String),
        kind: r.kind,
        winner_side: r.winnerSide,
        fees: r.fees,
        a_player: r.aPlayer,
        a_funder: r.aFunder,
        b_player: r.bPlayer,
        b_funder: r.bFunder,
        challenge: r.challenge,
        asset: r.asset,
        opened_at: r.openedAt,
        ts: r.ts,
        ...(d?.scores ? { scores: d.scores } : {}),
        parties: partiesOf(r),
      };
    }
    case "seats-start":
      return {
        ...base,
        type: "start",
        event_id: `${id}:start`,
        game: r.game === RAILCAR_GAME ? "railcar" : (ctx.gameOf(r.game) ?? r.game),
        entry: r.entry,
        entry_exact: String(r.entry),
        fees_exact: ["0", "0", "0"],
        kind: r.kind,
        winner_side: null,
        fees: [0, 0, 0],
        challenge: false,
        asset: 0,
        opened_at: r.openedAt,
        ts: r.ts,
        // A many-seat start names no parties: ingest_match_event builds them from this, the ride and the chunks.
        many_seat: true,
        car: r.car,
        places: r.places,
      };
    case "ride":
      return { ...base, type: "ride", event_id: `${id}:ride`, ride: r.ride };
    case "won":
      return { ...base, type: "won", paid_entry: true, event_id: `${id}:won`, game: ctx.gameOf(r.game) ?? r.game, entry: r.entry, entry_exact: r.entryExact ?? String(r.entry), winner: r.winner, loser: r.loser, points: r.txp, pool_fee: 0, pool_fee_exact: "0", season: r.tournament, ts: r.ts, challenge: r.challenge, asset: r.asset, opened_at: r.openedAt };
    case "chunk":
      return { ...base, type: "chunk", event_id: `${id}:chunk:${r.chunkNo}`, chunk_no: r.chunkNo, ...(r.seatLines ? { seat_lines: r.seatLines } : {}) };
    case "settled":
      return { ...base, type: "settled", event_id: `${id}:settled`, kind: r.kind, chunks: r.chunks, ts: Math.floor(Date.now() / 1000) };
  }
}

/**
 * Stores the Match records of one transaction. Safe to repeat and to call out of order. Returns how many
 * were new. `settled` carries no time on chain, so the ingest time stands in; pass `blockTime` to use the chain's.
 */
/**
 * Frees the table a Match held in the pool (migration 0023). Safe to repeat: a Match holds its table once. A failure never
 * stops the history: the table stays claimed until the pool repair reads the rollup.
 */
export const tableFreer = (rpc: Rpc) => async (matchKey: string, ran: boolean) => {
  try {
    await rpc("free_table", { p_match: matchKey, p_advanced: ran });
  } catch (e) {
    console.warn(`table of Match ${matchKey} not freed: ${String((e as Error).message ?? e).split("\n")[0].slice(0, 200)}`);
  }
};

/** A win (0) or a draw (2) is a Match that ran on its table, which moved one epoch on. Every other ending leaves the table's epoch unknown. */
const RAN_KINDS = new Set([0, 2]);

export async function ingestMatchRecords(rpc: Rpc, records: MatchRecord[], ctx: IngestContext & { blockTime?: number }): Promise<number> {
  let added = 0;
  for (const r of records) {
    const p = payloadOf(r, ctx);
    if (r.type === "settled" && ctx.blockTime !== undefined) p.ts = ctx.blockTime;
    if (await rpc("ingest_match_event", { p })) added += 1;
    if (r.type === "start") await ctx.onMatchEnded?.(matchKeyOf(r), RAN_KINDS.has(r.kind));
  }
  return added;
}
