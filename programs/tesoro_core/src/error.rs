use crate::ledger::lifecycle::LifecycleError;
use crate::ledger::many_seat::SeatError;
use crate::ledger::CoreError;
use anchor_lang::prelude::*;

/// Ledger errors (`CoreError`) are reported from this code on, one per variant.
pub const CORE_ERROR_OFFSET: u32 = 9_000;

#[error_code]
pub enum TesoroError {
    #[msg("signer is not authorised for this")]
    Unauthorized,
    #[msg("an account is not the one expected")]
    InvalidAccount,
    #[msg("an account must be writable")]
    NotWritable,
    #[msg("the Invite key must sign while the Invite gate is on")]
    InviteRequired,
    #[msg("a payer other than the wallet pays only through the sponsor")]
    PayerNeedsSponsor,
    #[msg("the sponsor is paused")]
    SponsorPaused,
    #[msg("only the sponsor's relayer is repaid")]
    NotSponsorRelayer,
    #[msg("the sponsor's cap for new Accounts is spent")]
    AccountsSponsorCap,
    #[msg("the sponsor's cap for Profiles is spent")]
    ProfilesSponsorCap,
    #[msg("the sponsor holds too little SOL")]
    SponsorShort,
    #[msg("the Game program or its ProgramData could not be proven")]
    GameProofInvalid,
    #[msg("the Game program is too large to hash")]
    ProgramTooLarge,
    #[msg("signer does not control the Game program")]
    NotGameControl,
    #[msg("no change is waiting")]
    NoPendingChange,
    #[msg("the change delay has not passed")]
    ChangeDelayNotElapsed,
    #[msg("the program does not hash to the approved build")]
    CodeHashMismatch,
    #[msg("the Game is not listed")]
    NotListed,
    /// No longer returned (`refresh_listing` of a current record succeeds); kept so codes do not move.
    #[msg("the listing already names the current deploy slot")]
    ListingCurrent,
    /// No longer returned (`refresh_listing` records a changed build); kept so codes do not move.
    #[msg("the program's code changed since it was approved")]
    CodeChanged,
    #[msg("this pair of Players has started too many Matches today")]
    PairLimitReached,
    #[msg("the Account has too many Matches open")]
    TooManyOpenMatches,
    #[msg("not enough Gemas")]
    NotEnoughGemas,
    #[msg("a public Match needs a Game listed at its approved build")]
    PublicNeedsListing,
    #[msg("a public Match needs a Tournament: open Tournament 1 first")]
    NoTournament,
    #[msg("name must be 3 to 20 letters, digits, spaces, '.', '_' or '-'")]
    InvalidName,
    #[msg("no such avatar")]
    InvalidAvatar,
    #[msg("a token account has the wrong mint")]
    WrongMint,
    #[msg("two pinned money accounts are the same account")]
    AliasedAccount,
    #[msg("an account the step needs was not passed")]
    MissingAccount,
    #[msg("the Reserve holds nothing beyond the USDO supply")]
    NoSurplus,
    #[msg("the Match is not in a state that allows this")]
    InvalidStage,
    #[msg("the Match's deadline has passed: only a refund can happen")]
    Expired,
    #[msg("the Match's deadline has not passed")]
    NotExpired,
    #[msg("the Game's program changed since the Match opened: only a refund can happen")]
    GameUpgraded,
    #[msg("entry is not one of 1, 5 or 10 Gemas")]
    InvalidEntry,
    #[msg("the Match's terms differ from the ones accepted")]
    TermsMismatch,
    #[msg("a Player cannot join their own Match")]
    SelfMatch,
    #[msg("the new deadline is out of range")]
    InvalidDeadline,
    #[msg("the receipt cannot be closed yet")]
    ReceiptTooYoung,
    #[msg("the pair record is still in its window")]
    PairWindowOpen,
    #[msg("a car has 2 to 100 seats, its minimum at most its maximum")]
    BadSeatBounds,
    #[msg("boarding has ended")]
    BoardingOver,
    #[msg("no free seat")]
    CarFull,
    #[msg("too few seats to depart")]
    BelowMinimum,
    #[msg("a placed result names one to three distinct taken seats")]
    BadResult,
    #[msg("the seat is not taken by this Player")]
    NotSeated,
    #[msg("no seat on this page is owed a refund")]
    NothingToRefund,
    #[msg("the car is not finished")]
    CarNotFinished,
    #[msg("the Tournament is not at the stage this step needs")]
    WrongTournamentStage,
    #[msg("sealing starts at the Tournament's end plus its seal grace")]
    SealNotStarted,
    #[msg("not every TXP record is sealed yet")]
    SealIncomplete,
    #[msg("the account is not a TXP record or shard of this Tournament")]
    WrongRecord,
    #[msg("the review window is over")]
    ReviewOver,
    #[msg("the review window is still open")]
    ReviewNotOver,
    #[msg("Tournaments are drawn in order: the previous one has not requested its draw")]
    DrawOutOfOrder,
    #[msg("this answer is not for the outstanding draw request")]
    StaleRequest,
    #[msg("this answer window's draw request was already made")]
    AlreadyAsked,
    #[msg("big prizes are resolved in order")]
    ResolveOutOfOrder,
    #[msg("the plan has no such prize")]
    NoSuchPrize,
    #[msg("the record does not cover the drawn point")]
    RecordDoesNotCover,
    #[msg("the prize is not resolved, went to the Rollover or was already paid")]
    PrizeNotClaimable,
    #[msg("the Account did not win this prize")]
    NotTheWinner,
    #[msg("the ID check's approval has expired")]
    KycExpired,
    #[msg("the claim window is over")]
    ClaimWindowClosed,
    #[msg("the claim window is still open")]
    ClaimWindowOpen,
    #[msg("an account was passed twice")]
    DuplicateAccount,
    #[msg("this draw request is for another answer window or provider")]
    NotThisWindow,
    #[msg("this Tournament has no backup randomness provider")]
    NoBackup,
    #[msg("the account is not the backup request this draw is waiting on")]
    WrongBackupAnswer,
    #[msg("the backup provider has answered: draw with its answer")]
    BackupAnswered,
    #[msg("the backup provider has not answered")]
    NotAnswered,
    #[msg("the provider took more lamports than allowed, or changed the payer's account")]
    FeeTooHigh,
    #[msg("the answer came after its window ended")]
    AnswerTooLate,
    #[msg("the backup request already exists")]
    BackupAlreadyAsked,
    #[msg("the Game's deploy slot moved: send refresh_listing first")]
    BuildNotRecorded,
    #[msg("this Challenge is for another Account")]
    NotYourChallenge,
    #[msg("the Match's opener is on a Break or Self-Excluded")]
    OpenerAway,
    #[msg("only a private Match names an opponent")]
    OpponentNeedsPrivate,
}

pub fn core_err(e: CoreError) -> Error {
    Error::from(AnchorError {
        error_name: e.name().to_string(),
        error_code_number: CORE_ERROR_OFFSET.saturating_add(e.code()),
        error_msg: e.msg().to_string(),
        error_origin: None,
        compared_values: None,
    })
}

pub fn lc_err(e: LifecycleError) -> Error {
    match e {
        LifecycleError::InvalidStage => TesoroError::InvalidStage.into(),
        LifecycleError::Expired => TesoroError::Expired.into(),
        LifecycleError::NotExpired => TesoroError::NotExpired.into(),
        LifecycleError::GameUpgraded => TesoroError::GameUpgraded.into(),
        LifecycleError::BuildNotRecorded => TesoroError::BuildNotRecorded.into(),
        LifecycleError::NotOpponent => TesoroError::NotYourChallenge.into(),
        LifecycleError::InvalidEntry => TesoroError::InvalidEntry.into(),
        LifecycleError::TermsMismatch => TesoroError::TermsMismatch.into(),
        LifecycleError::SelfMatch => TesoroError::SelfMatch.into(),
        LifecycleError::InvalidDeadline => TesoroError::InvalidDeadline.into(),
        LifecycleError::Math => ProgramError::ArithmeticOverflow.into(),
    }
}

pub fn seat_err(e: SeatError) -> Error {
    match e {
        SeatError::BadSeatBounds => TesoroError::BadSeatBounds.into(),
        SeatError::BadEntry => TesoroError::InvalidEntry.into(),
        SeatError::NotBoarding | SeatError::NotDeparted | SeatError::NotRefunding => {
            TesoroError::InvalidStage.into()
        }
        SeatError::BoardingOver => TesoroError::BoardingOver.into(),
        SeatError::Full => TesoroError::CarFull.into(),
        SeatError::BelowMinimum => TesoroError::BelowMinimum.into(),
        SeatError::NotGame => TesoroError::Unauthorized.into(),
        SeatError::GameUpgraded => TesoroError::GameUpgraded.into(),
        SeatError::BuildNotRecorded => TesoroError::BuildNotRecorded.into(),
        SeatError::BadResult => TesoroError::BadResult.into(),
        SeatError::Expired => TesoroError::Expired.into(),
        SeatError::NotExpired => TesoroError::NotExpired.into(),
        SeatError::Math => ProgramError::ArithmeticOverflow.into(),
    }
}
