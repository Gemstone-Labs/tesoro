import "server-only";
import { Connection } from "@solana/web3.js";
import { matchAddressOf, parseMatchKey } from "@/lib/chain/match-id";
import { supabaseRpc } from "@/server/history/db";
import { endStateOf } from "@/server/history/end-state";
import { matchPage, tournamentWins } from "@/server/history/reads";
import bs58 from "bs58";
import { CORE_ID, tournamentPda } from "@/lib/chain/core/pdas";
import { TOURNAMENT_DISCRIMINATOR, decodeTournamentState } from "@/lib/chain/core/tournament-state";
import { gpaRpc } from "@/lib/chain/rpc-config";
import { runsFromEndState } from "@/server/admin/runs";
import type { RunBatches, TournamentInput } from "@/lib/review/flags";
import { openConnection } from "@/lib/chain/connection";

/** Matches per Tournament whose run logs are read: the most recent. Keeps one review to a few database calls. */
const MAX_MATCHES_PER_TOURNAMENT = 400;

/**
 * The batch cadence of each Block Burst run, from the end states the keeper stores in the Match history (ticket 33): the
 * table is reused, so the Board accounts the old Matches kept are gone. Matches of other Games, and ones with no kept log,
 * give nothing.
 */
async function loadRuns(matchIds: string[]): Promise<RunBatches[]> {
  const runs: RunBatches[] = [];
  for (let i = 0; i < matchIds.length; i += 25) {
    const batch = await Promise.all(
      matchIds.slice(i, i + 25).map(async (id) => {
        const key = parseMatchKey(id);
        const address = matchAddressOf(id);
        if (!key || !address) return [];
        const [stored, page] = await Promise.all([endStateOf(supabaseRpc, address.toBase58()), matchPage(supabaseRpc, key)]);
        if (!stored || stored.state.game !== "block-puzzle" || !page?.sides[1]) return [];
        return runsFromEndState(id, [page.sides[0].player, page.sides[1].player], stored.state);
      }),
    );
    runs.push(...batch.flat());
  }
  return runs;
}

let conn: Connection | null = null;
const connection = () => (conn ??= openConnection(gpaRpc(process.env.TESORO_GPA_RPC)));

/** Public chain reads for the given Tournaments: their wins and the Block Burst runs of those Matches. */
export async function loadTournaments(tournaments: number[]): Promise<TournamentInput[]> {
  return Promise.all(
    tournaments.map(async (tournament) => {
      const wins = await tournamentWins(supabaseRpc, tournament);
      const recent = [...wins].sort((a, b) => b.ts - a.ts).slice(0, MAX_MATCHES_PER_TOURNAMENT).map((w) => w.matchId);
      return { tournament, wins, runs: await loadRuns(recent) };
    }),
  );
}

export async function reviewWindows() {
  // Sealing can happen late, so the latest number cannot bound the open reviews.
  const rows = await connection().getProgramAccounts(CORE_ID, {
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(TOURNAMENT_DISCRIMINATOR) } }],
  });
  return rows.flatMap(({ pubkey, account }) => {
    const tournament = decodeTournamentState(pubkey, account.data);
    return tournamentPda(tournament.n).equals(pubkey) ? [tournament] : [];
  })
    .sort((a, b) => Number(b.n - a.n));
}
