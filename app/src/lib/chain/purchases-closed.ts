/** Shown while buying Gemas is stopped (`TESORO_PURCHASES_CLOSED=1` on the app's server). */
export const PURCHASES_CLOSED = "Buying Gemas is paused for now. You can still cash out.";
/** Shown when the page cannot learn whether Gemas are on sale (the app's server did not answer): it buys nothing then. */
export const PURCHASES_UNCONFIRMED = "We couldn’t reach Tesoro to check that Gemas are on sale, so nothing was bought. Try again in a moment.";
/** The server's refusal of a purchase while they are stopped. */
export const PURCHASES_CLOSED_CODE = "purchases-closed";

/** A purchase that was not sent because buying is stopped: nothing was taken. */
export class PurchasesClosedError extends Error {
  constructor(options?: ErrorOptions) {
    super(PURCHASES_CLOSED, options);
    this.name = "PurchasesClosedError";
  }
}
