/**
 * The entries switch: `TESORO_ENTRIES_CLOSED=1` on the app's server closes every open, join and boarding for a release (a
 * core upgrade that needs no Match left open). Exits, refunds and claims are never closed by it.
 */
export const entriesClosed = (env: NodeJS.ProcessEnv = process.env): boolean => env.TESORO_ENTRIES_CLOSED === "1";
