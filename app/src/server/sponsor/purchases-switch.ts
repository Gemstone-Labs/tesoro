const ON = new Set(["1", "true", "on", "yes"]);
const OFF = new Set(["", "0", "false", "off", "no"]);
let warned = false;

/**
 * The purchases switch: `TESORO_PURCHASES_CLOSED` on the app's server stops the sale of Gemas, sponsored or paid by the
 * Player. Entries, cash-outs, refunds and claims are never closed by it. A value it does not know stops sales too: whoever set
 * one meant to stop them, and nothing else would tell them that it did not work.
 */
export function purchasesClosed(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = (env.TESORO_PURCHASES_CLOSED ?? "").trim().toLowerCase();
  if (OFF.has(value)) return false;
  if (!ON.has(value) && !warned) {
    warned = true;
    console.warn("[sponsor] TESORO_PURCHASES_CLOSED has a value we do not know, so buying Gemas is stopped. Use 1 to stop it, 0 to sell.");
  }
  return true;
}
