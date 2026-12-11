/**
 * Byte length of the current layout of accounts devnet may still hold in older layouts (tesoro_core `MatchState::SPACE`
 * of the paid-entry core; the Source and Offer sizes are the economy upgrade's, for the lists ticket 05 removes). Matches
 * written by earlier programs have other lengths and cannot be decoded; a list of "every MatchState" would throw on the
 * first one. Every `core.account.<type>.all()` is therefore filtered to the current length (`onlyCurrentLayouts`).
 */
export const CURRENT_SIZE = { matchState: 358, sourceState: 170, offerState: 191 } as const;

type AccountClient = { all: (filters?: unknown[]) => Promise<unknown[]> };

/** Makes `program.account.<type>.all()` skip accounts of an older layout. */
export function onlyCurrentLayouts(program: { account: Record<string, unknown> }): void {
  for (const [name, size] of Object.entries(CURRENT_SIZE)) {
    const client = program.account[name] as AccountClient | undefined;
    if (!client) continue;
    const all = client.all.bind(client);
    client.all = (filters = []) => all([{ dataSize: size }, ...filters]);
  }
}
