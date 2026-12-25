import { fmtGemas } from "../format";
import { TXP_PER_GEMA_ENTERED } from "./rules";

/** What winning a Match gives: TXP for a public Match, both entries (in Gemas) for a private one. `entry` in whole Gemas. */
export type WinOf = { kind: "txp"; txp: number } | { kind: "gemas"; gemas: number };

/** TXP a public win at this entry earns: 100 per Gema. */
export const winTxp = (entry: number): number => entry * Number(TXP_PER_GEMA_ENTERED);

export function winOf(entry: number, isPrivate: boolean): WinOf {
  return isPrivate ? { kind: "gemas", gemas: entry * 2 } : { kind: "txp", txp: winTxp(entry) };
}

/** The Challenge sheet's line (ticket 06). */
export const PRIVATE_WIN_LINE = "Private: winner takes both entries, no TXP";

/** One line under an entry: what its win gives. */
export function winLine(entry: number, isPrivate: boolean): string {
  const w = winOf(entry, isPrivate);
  return w.kind === "gemas" ? PRIVATE_WIN_LINE : `Win ${w.txp.toLocaleString("en-US")} TXP for this Tournament's prize draw`;
}

export const winText = (w: WinOf) => (w.kind === "txp" ? `${w.txp.toLocaleString("en-US")} TXP` : `${fmtGemas(w.gemas)} Gemas`);

/** What a public win at this entry is worth in the draw: each TXP covers one point on the line every prize is drawn from. */
export const winChances = (entry: number): string => `a win = ${winTxp(entry).toLocaleString("en-US")} chances at every prize`;
