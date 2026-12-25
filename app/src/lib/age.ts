/**
 * The 18+ confirmation: asked once per Account, before its first purchase or first entry in any Game. The record on the
 * server decides (`age_confirmations`); nothing in this browser stands in for it.
 */

/** The sponsor's refusal of a purchase or an entry for an Account with no confirmation: the page asks, then goes on. */
export const AGE_REQUIRED = "age-required";
/** The record could not be read, so nothing is built: the page says to try again. */
export const AGE_UNREAD = "age-unread";

export const AGE_REQUIRED_TEXT = "Confirm you are 18 or older before you buy Gemas or enter a Match.";
export const AGE_UNREAD_TEXT = "We couldn’t check that you confirmed you are 18 or older, so nothing was sent. Try again in a moment.";

/** The Account has not confirmed: `useAgeQuestion` turns this into the question. */
export class AgeRequiredError extends Error {
  constructor() {
    super(AGE_REQUIRED_TEXT);
    this.name = "AgeRequiredError";
  }
}
