/**
 * Tournament windows as the core reads them (`programs/tesoro_core/src/ledger/tournament.rs`). Anyone may open the
 * next Tournament once the latest has ended (`open_tournament`, permissionless); it starts where the previous one ended
 * and lasts the Config length. A purchase needs one that sells now, a public settle one that still takes TXP, so the
 * transaction that needs it prepends the opens.
 */

export interface TournamentWindow {
  n: bigint;
  /** Unix seconds. */
  end: number;
  sealGraceSecs: number;
}

export interface TournamentSettings {
  tournamentSecs: number;
  sealGraceSecs: number;
}

/** `sells`: purchases go to its Pool until `end`. `takesTxp`: settles credit it until `end + seal grace`. */
export type TournamentNeed = "sells" | "takesTxp";

const meets = (t: TournamentWindow, now: number, need: TournamentNeed) => now < t.end + (need === "takesTxp" ? t.sealGraceSecs : 0);

/**
 * The Tournament numbers to open, in order, before an instruction that needs the latest one to `need` at `now`.
 * `latest`: the highest opened (`Config.latest_tournament`), `null` when none was. Tournament 1 starts now, so it is
 * always enough by itself.
 */
export function tournamentsToOpen(latest: TournamentWindow | null, settings: TournamentSettings, now: number, need: TournamentNeed): bigint[] {
  if (!latest) return [1n];
  const out: bigint[] = [];
  let t = latest;
  while (!meets(t, now, need)) {
    t = { n: t.n + 1n, end: t.end + settings.tournamentSecs, sealGraceSecs: settings.sealGraceSecs };
    out.push(t.n);
  }
  return out;
}
