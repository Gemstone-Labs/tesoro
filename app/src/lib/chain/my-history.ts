import type { HistoryRow } from "./history";

/**
 * An Account's finished Matches, newest first, each once: the Match history (`history`) plus the ones its live list still
 * holds (`live`). A Match's account is closed soon after it finishes, so the live list alone misses nearly all of them.
 * `undefined` / a null `live` means not read yet, a null `history` that it is not available. Null while a read could still
 * turn "none" into some.
 */
export function finishedRows(history: HistoryRow[] | null | undefined, live: HistoryRow[] | null): HistoryRow[] | null {
  if (history === undefined || (!live && !history?.length)) return null;
  const seen = new Set(history?.map((r) => r.id));
  return [...(history ?? []), ...(live ?? []).filter((r) => !seen.has(r.id))].sort((a, b) => b.at - a.at);
}
