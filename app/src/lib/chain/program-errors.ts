import { programs } from "./idl/error-names";

// Ledger errors from core_errors! are outside Anchor’s IDL.
export const CORE = ["Math", "EntryLimitReached", "OnBreak", "SelfExcluded", "InvalidBreak", "InvalidSelfExclusion", "ProtectionCannotShorten", "NotWholeGemas", "FeeAboveMax", "BelowMinimum", "ReceivedBelowMin", "InvalidConfig", "TournamentNotNext", "TournamentNotEnded", "NoRunningTournament"];
const byAddress = new Map(Object.values(programs).map(p => [p.address, p.names]));

// Nested calls log the inner failure first. A bare number is ambiguous unless
// the caller knows which program it invoked.
export function programErrorName(e: unknown, fallbackAddress?: string): string | null {
  const logs = (e as { logs?: unknown } | null)?.logs;
  const text = e instanceof Error ? [e.message, ...(Array.isArray(logs) ? logs : [])].join("\n") : String(e);
  const named = /Error Code: (\w+)/.exec(text);
  if (named) return named[1];
  const failed = /Program (\w+) failed: custom program error: (0x[\da-f]+|\d+)/i.exec(text);
  const address = failed?.[1] ?? fallbackAddress;
  if (!address) return null;
  const raw = failed?.[2] ?? /custom program error: (0x[\da-f]+|\d+)/i.exec(text)?.[1] ?? /\bCustom\W+(\d+)/.exec(text)?.[1];
  if (!raw) return null;
  const code = Number(raw);
  if (address === programs.tesoro_core.address && code >= 9000) return CORE[code - 9000] ?? null;
  return byAddress.get(address)?.[code - 6000] ?? null;
}

export const PROGRAM_WORDS: Record<string, string> = {
  CarNotFinished: "This car is still running.",
  WrongTournamentStage: "This step isn't available at this stage of the Tournament.",
  SealNotStarted: "It's too early to start Sealing this Tournament.",
  SealIncomplete: "Wait for Sealing to finish.",
  WrongRecord: "This TXP record isn't valid for this Tournament.",
  ReviewOver: "The review period has ended.",
  ReviewNotOver: "The review period is still open.",
  DrawOutOfOrder: "The previous Tournament must start its draw first.",
  StaleRequest: "That result belongs to an earlier request.",
  AlreadyAsked: "A draw has already been requested for this period.",
  ResolveOutOfOrder: "The previous big prize needs a winner first.",
  NoSuchPrize: "This prize isn't part of the Tournament.",
  RecordDoesNotCover: "This TXP record doesn't include the drawn point.",
  PrizeNotClaimable: "This prize isn't available to claim.",
  NotTheWinner: "This Account didn't win that prize.",
  KycExpired: "Your ID check has expired. Complete it again to claim your prize.",
  ClaimWindowClosed: "The time to claim this prize has passed.",
  ClaimWindowOpen: "There's still time to claim this prize.",
  DuplicateAccount: "This request included the same account twice. Reload and try again.",
  NotThisWindow: "This request doesn't match the current draw period.",
  NoBackup: "This Tournament has no backup draw provider.",
  WrongBackupAnswer: "That result doesn't match the pending backup draw.",
  BackupAnswered: "The backup draw result is already available.",
  NotAnswered: "The backup draw result hasn't arrived yet.",
  FeeTooHigh: "The draw provider's charge didn't match the agreed terms.",
  AnswerTooLate: "The draw result arrived after the deadline.",
  BackupAlreadyAsked: "A backup draw has already been requested.",
  BuildNotRecorded: "This Game is being updated. Try again in a few minutes.",
  NotYourChallenge: "This Challenge was sent to another Player. Only they can accept it.",
  OpenerAway: "The Player who opened this Match is taking a break, so it can't be joined.",
  OpponentNeedsPrivate: "Only a Challenge can be sent to one Player.",
  NotUntabled: "This Match isn't waiting for a table.",
  TableWaitNotOver: "Give the Match more time to find a table.",
  CannotSkip: "You can't skip this step right now.",
  RevealOwed: "The cards are being shown. Try again in a moment.",
  NothingToReveal: "The cards are already shown.",
  RevealTooSoon: "The cards are not ready yet. Try again in a moment.",
  ClockMoved: "That turn has already moved on.",
  NotLegacy: "This Match record isn't eligible for removal.",
  CarPastDeadline: "This car ran out of time. Only refunds are available.",
  NotOperator: "Only the game operator can do this.",
  BadConfig: "The game settings are invalid.",
  BadTableSlot: "This table is no longer available.",
  NotAssigned: "Your Match was assigned to a different table.",
  SeatsNotOpen: "The seats aren't open yet.",
  SeatsOpen: "The seats are still open.",
  SeatsMissing: "This table has no seats yet.",
  SeatNotBlank: "A seat still belongs to an earlier Match.",
  RingFull: "The table needs to save earlier results before it can continue.",
  NoResult: "There's no result for this Match yet.",
  NoReceipt: "The previous result hasn't been confirmed long enough to free this seat.",
  BadSlot: "This result isn't ready for that step.",
  NotDirty: "This table has no new result to save.",
  NotCommitted: "The table result hasn't been saved yet.",
  ResetTooEarly: "This table isn't ready to reset yet.",
  BadTable: "This isn't the right table for this result.",
  BadFeeVault: "The game server couldn't verify where to send the fee.",
  StartWindowPassed: "The deadline to start this Match has passed.",
};
