import { programs } from "./idl/error-names";
import { programErrorName, PROGRAM_WORDS } from "./program-errors";
import { plainError } from "../errors";

export { CORE } from "./program-errors";

/**
 * What a refused entry, purchase or cash-out says in plain words. tesoro_core numbers its errors in two ranges: TesoroError
 * from 6000 (Anchor's `#[error_code]`, by position in error.rs) and the ledger's CoreError from 9000 (`CORE_ERROR_OFFSET`,
 * by position in `core_errors!` in ledger/mod.rs). The name is read from the program log ("Error Code: X") first and the
 * number second, so a log-less failure still reads well.
 */
export const TESORO = programs.tesoro_core.names;

/** Plain words for the errors a Player can run into. Names not listed here fall through to `plainError`. */
export const ENTRY_WORDS: Record<string, string> = {
  ...PROGRAM_WORDS,
  NotEnoughGemas: "You don't have enough Gemas for this entry. Buy Gemas in your Wallet.",
  InvalidEntry: "That entry size isn't available. Pick $1, $5 or $10.",
  TermsMismatch: "This Match changed since you saw it. Go back and pick it again.",
  SelfMatch: "You can't play a Match against yourself.",
  PublicNeedsListing: "This Game isn't open for public Matches right now. Challenge a friend instead.",
  NotListed: "This Game isn't open for public Matches right now. Challenge a friend instead.",
  NoTournament: "The next Tournament is about to start. Try again in a moment.",
  NoRunningTournament: "The next Tournament is about to start. Try again in a moment.",
  TooManyOpenMatches: "You already have the most Matches open at once. Finish or cancel one first.",
  PairLimitReached: "You've played this opponent as often as allowed today.",
  EntryLimitReached: "This entry would go over your Entry Limit for the period.",
  OnBreak: "You are on a Break, so you can't enter a Match until it ends.",
  SelfExcluded: "You are Self-Excluded, so you can't enter a Match.",
  GameUpgraded: "This Game was upgraded since the Match opened. It can only be refunded.",
  InvalidStage: "This Match is no longer open.",
  Expired: "This Match ran out of time.",
  NotWholeGemas: "Buy whole Gemas: one or more.",
  FeeAboveMax: "The fee went up since you saw it. Check the new fee and try again.",
  BelowMinimum: "You can cash out 1 USDO or more.",
  ReceivedBelowMin: "You would receive less than you were shown. Check the new amount and try again.",
  WrongMint: "That token can't be used here.",
  SponsorPaused: "Free transactions are paused. Your wallet pays the network fee.",
  SponsorShort: "Free transactions are used up for now. Your wallet pays the network fee.",
  AccountsSponsorCap: "Free new Accounts are used up for now. Your wallet pays for its own.",
  ProfilesSponsorCap: "Free profile setup is used up for now. Your wallet pays for its own.",
  InviteRequired: "You need an Invite to create an Account.",
  Unauthorized: "Your wallet can't do this.",
  InvalidAccount: "Something in this request doesn't match your account. Reload and try again.",
};

/** Entry failures without a program log default to tesoro_core. */
export function errorNameOf(e: unknown): string | null {
  return programErrorName(e, programs.tesoro_core.address);
}

/** The sentence for a failed step: ours when we know the error, else the shared `plainError`. */
export function entryError(e: unknown): string {
  const name = errorNameOf(e);
  return name && Object.hasOwn(ENTRY_WORDS, name) ? ENTRY_WORDS[name] : plainError(e);
}
