use crate::ledger::lifecycle::LifecycleError;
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
    #[msg("the listing already names the current deploy slot")]
    ListingCurrent,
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
}

pub fn core_err(e: CoreError) -> Error {
    Error::from(AnchorError {
        error_name: e.name().to_string(),
        error_code_number: CORE_ERROR_OFFSET + e.code(),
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
        LifecycleError::InvalidEntry => TesoroError::InvalidEntry.into(),
        LifecycleError::TermsMismatch => TesoroError::TermsMismatch.into(),
        LifecycleError::SelfMatch => TesoroError::SelfMatch.into(),
        LifecycleError::InvalidDeadline => TesoroError::InvalidDeadline.into(),
        LifecycleError::Math => ProgramError::ArithmeticOverflow.into(),
    }
}
