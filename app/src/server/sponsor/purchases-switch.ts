/**
 * The purchases switch: `TESORO_PURCHASES_CLOSED=1` on the app's server stops the sale of Gemas, sponsored or paid by the
 * Player. Entries, cash-outs, refunds and claims are never closed by it.
 */
export const purchasesClosed = (env: NodeJS.ProcessEnv = process.env): boolean => env.TESORO_PURCHASES_CLOSED === "1";
