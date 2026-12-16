import { plainError } from "../errors";

/**
 * What a refused entry, purchase or cash-out says in plain words. tesoro_core numbers its errors in two ranges: TesoroError
 * from 6000 (Anchor's `#[error_code]`, by position in error.rs) and the ledger's CoreError from 9000 (`CORE_ERROR_OFFSET`,
 * by position in `core_errors!` in ledger/mod.rs). The name is read from the program log ("Error Code: X") first and the
 * number second, so a log-less failure still reads well.
 */
export const TESORO = ["Unauthorized", "InvalidAccount", "NotWritable", "InviteRequired", "PayerNeedsSponsor", "SponsorPaused", "NotSponsorRelayer", "AccountsSponsorCap", "ProfilesSponsorCap", "SponsorShort", "GameProofInvalid", "ProgramTooLarge", "NotGameControl", "NoPendingChange", "ChangeDelayNotElapsed", "CodeHashMismatch", "NotListed", "ListingCurrent", "CodeChanged", "PairLimitReached", "TooManyOpenMatches", "NotEnoughGemas", "PublicNeedsListing", "NoTournament", "InvalidName", "InvalidAvatar", "WrongMint", "AliasedAccount", "MissingAccount", "NoSurplus", "InvalidStage", "Expired", "NotExpired", "GameUpgraded", "InvalidEntry", "TermsMismatch", "SelfMatch", "InvalidDeadline", "ReceiptTooYoung", "PairWindowOpen", "BadSeatBounds", "BoardingOver", "CarFull", "BelowMinimum", "BadResult", "NotSeated", "NothingToRefund", "CarNotFinished", "WrongTournamentStage", "SealNotStarted", "SealIncomplete", "WrongRecord", "ReviewOver", "ReviewNotOver", "DrawOutOfOrder", "StaleRequest", "AlreadyAsked", "ResolveOutOfOrder", "NoSuchPrize", "RecordDoesNotCover", "PrizeNotClaimable", "NotTheWinner", "KycExpired", "ClaimWindowClosed", "ClaimWindowOpen", "DuplicateAccount", "NotThisWindow", "NoBackup", "WrongBackupAnswer", "BackupAnswered", "NotAnswered", "FeeTooHigh", "AnswerTooLate", "BackupAlreadyAsked"];
export const CORE = ["Math", "EntryLimitReached", "OnBreak", "SelfExcluded", "InvalidBreak", "InvalidSelfExclusion", "ProtectionCannotShorten", "NotWholeGemas", "FeeAboveMax", "BelowMinimum", "ReceivedBelowMin", "InvalidConfig", "TournamentNotNext", "TournamentNotEnded", "NoRunningTournament"];

/** Plain words for the errors a Player can run into. Names not listed here fall through to `plainError`. */
export const ENTRY_WORDS: Record<string, string> = {
  NotEnoughGemas: "You don't have enough Gemas for this entry. Buy Gemas in your Wallet.",
  InvalidEntry: "That entry size isn't available. Pick $1, $5 or $10.",
  TermsMismatch: "This Match changed since you saw it. Go back and pick it again.",
  SelfMatch: "You can't join a Match you opened.",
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

function nameOf(text: string): string | null {
  const named = /Error Code: (\w+)/.exec(text);
  if (named) return named[1];
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(text);
  const dec = /"Custom":\s*(\d+)/.exec(text);
  const code = hex ? parseInt(hex[1], 16) : dec ? Number(dec[1]) : null;
  if (code === null) return null;
  if (code >= 9000) return CORE[code - 9000] ?? null;
  if (code >= 6000) return TESORO[code - 6000] ?? null;
  return null;
}

/** The program's name for the error behind `e` (`NotEnoughGemas`, ...), or null when it is not one of tesoro_core's. */
export function errorNameOf(e: unknown): string | null {
  return nameOf(e instanceof Error ? `${e.message}\n${(e as { logs?: string[] }).logs?.join("\n") ?? ""}` : String(e));
}

/** The sentence for a failed step: ours when we know the error, else the shared `plainError`. */
export function entryError(e: unknown): string {
  const name = errorNameOf(e);
  return (name && ENTRY_WORDS[name]) || plainError(e);
}
