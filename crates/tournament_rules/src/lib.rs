//! Paid-entry Tournament rules (spec `.scratch/paid-entry/spec.md`, ADR "Paid entry").
//!
//! Pure integer arithmetic only, so `tesoro_core`, the keeper and the app (via
//! `tests/vectors.json`) compute the same numbers.

pub mod draw;
pub mod plan;
pub mod railcar;

/// TXP a public Match winner earns per whole Gema of their entry.
pub const TXP_PER_GEMA_ENTERED: u64 = 100;

/// TXP handed out per Gema burned: a head-to-head Match burns two entries and
/// pays one winner, so this is half of [`TXP_PER_GEMA_ENTERED`]. Railcar uses it
/// directly.
pub const TXP_PER_GEMA_BURNED: u64 = TXP_PER_GEMA_ENTERED / 2;

/// TXP a public Match winner earns for an entry of `entry_gemas` whole Gemas;
/// `None` when it does not fit in a `u64`.
pub fn public_win_txp(entry_gemas: u64) -> Option<u64> {
    entry_gemas.checked_mul(TXP_PER_GEMA_ENTERED)
}
