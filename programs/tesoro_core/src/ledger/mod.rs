//! Pure rules of `tesoro_core` (spec `.scratch/paid-entry/spec.md`, ADR 0017): Gema units and the
//! entry ladder, purchase and cash-out fees, Config bounds, which Tournament a settle credits, the
//! Match result table and Protections.
//!
//! Nothing in here touches accounts, CPIs, clocks or syscalls: every function takes plain values
//! (identities are 32-byte keys, time is a unix timestamp). Every mutating function validates
//! completely before it mutates, so an `Err` leaves its inputs untouched.

pub mod lifecycle;
pub mod many_seat;
pub mod money;
pub mod protections;
pub mod tournament;

pub use money::*;
pub use protections::*;
pub use tournament::*;

/// Identity of an Account, Game, ... (a Solana public key in the program).
pub type Key = [u8; 32];

/// Basis points denominator.
pub const BPS: u64 = 10_000;

/// One Gema in base units: the same scale as USDC and USDO, so 1 Gema = 1,000,000 units = $1.
pub const GEMA: u64 = tournament_rules::plan::USDO;
/// One USDO (and one USDC) in base units.
pub const USDO: u64 = tournament_rules::plan::USDO;
/// The entry ladder, in whole Gemas: $1, $5 and $10.
pub const ENTRY_ONE: u64 = 1;
pub const ENTRY_FIVE: u64 = 5;
pub const ENTRY_TEN: u64 = 10;
/// The ladder in base units. Entries are checked against exactly this list.
pub const ENTRY_SIZES: [u64; 3] = [ENTRY_ONE * GEMA, ENTRY_FIVE * GEMA, ENTRY_TEN * GEMA];
/// Railcar's entry: the 1-Gema size.
pub const RAILCAR_ENTRY: u64 = ENTRY_ONE * GEMA;

/// Time a Match has before anybody may refund it as abandoned. A join resets it from the join.
pub const MATCH_TIMEOUT_SECS: i64 = 60 * 60;

/// What is known about a Game's program compared with the build a Match opened under. A moved
/// deploy slot alone says nothing: the loader's `ExtendProgram` moves it and keeps the code, so
/// both `Same` and `Changed` need the program's hash recorded on the Game record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Build {
    /// The code is the code the Match opened under.
    Same,
    /// The code was hashed and differs, or the loader no longer holds the program.
    Changed,
    /// The deploy slot moved and nobody has hashed the program since (`refresh_listing`).
    NotRecorded,
}

/// Whether `entry` (base units) is one of the ladder sizes.
pub fn is_ladder_entry(entry: u64) -> bool {
    ENTRY_SIZES.contains(&entry)
}

macro_rules! core_errors {
    ($($name:ident => $msg:literal),* $(,)?) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        #[repr(u32)]
        pub enum CoreError { $($name),* }
        impl CoreError {
            pub fn code(self) -> u32 { self as u32 }
            pub fn name(self) -> &'static str { match self { $(Self::$name => stringify!($name)),* } }
            pub fn msg(self) -> &'static str { match self { $(Self::$name => $msg),* } }
        }
    };
}

core_errors! {
    Math => "arithmetic overflow or division by zero",
    EntryLimitReached => "entry exceeds the entry limit for this period",
    OnBreak => "the account is on a break",
    SelfExcluded => "the account is self-excluded",
    InvalidBreak => "a break lasts 1 to 42 days",
    InvalidSelfExclusion => "a self-exclusion lasts 6 to 60 months",
    ProtectionCannotShorten => "a protection can be extended but never shortened",
    NotWholeGemas => "amount must be a whole number of Gemas, at least one",
    FeeAboveMax => "the fee is above the maximum the Player signed",
    BelowMinimum => "amount is below the minimum",
    ReceivedBelowMin => "the Player would receive less than the minimum they signed",
    InvalidConfig => "a Config value is out of its bounds",
    TournamentNotNext => "Tournaments open in order, one number after the last",
    TournamentNotEnded => "the previous Tournament has not ended",
    NoRunningTournament => "no Tournament is running: open the next one first",
}

pub type CoreResult<T> = Result<T, CoreError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ladder_is_one_five_and_ten_dollars() {
        assert_eq!(ENTRY_SIZES, [1_000_000, 5_000_000, 10_000_000]);
        assert!(is_ladder_entry(5_000_000));
        assert!(!is_ladder_entry(2_000_000));
        assert!(!is_ladder_entry(500));
        assert!(!is_ladder_entry(0));
        assert_eq!(RAILCAR_ENTRY, 1_000_000);
    }
}
