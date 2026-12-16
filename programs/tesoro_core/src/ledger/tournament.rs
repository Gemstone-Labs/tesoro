//! Tournament numbering and which Tournament a settle credits (spec "Which Tournament gets the
//! TXP", "Tournament").
//!
//! Tournaments are numbered from 1 with no gaps. Tournament `n` starts where `n − 1` ended and
//! lasts the Config length in force when it was opened. A decisive public settle credits the
//! Tournament stored at pairing while that Tournament is still running (its end plus its seal
//! grace has not passed), otherwise the latest one opened if that is still running; nobody who
//! lands the transaction can choose.

use super::*;

/// TXP shards per Tournament.
pub const TXP_SHARDS: u8 = 16;

/// The shard an Account's TXP record counts in: the top four bits of its key's first byte.
pub fn shard_of(account: &Key) -> u8 {
    account[0] >> 4
}

/// What the settle needs to know of a Tournament.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Window {
    pub n: u64,
    pub start: i64,
    pub end: i64,
    pub seal_grace_secs: i64,
}

impl Window {
    /// Settles may still add TXP: sealing starts at `end + seal_grace_secs`.
    pub fn takes_txp(&self, now: i64) -> bool {
        now < self.end.saturating_add(self.seal_grace_secs)
    }

    /// Purchases go to this Tournament's Pool.
    pub fn sells(&self, now: i64) -> bool {
        self.start <= now && now < self.end
    }
}

/// The Tournament a decisive public settle credits: the one stored at pairing while it still takes
/// TXP, else the latest one opened if it still does. `None`: the next Tournament must be opened
/// first.
pub fn credited(paired: Option<Window>, latest: Option<Window>, now: i64) -> Option<u64> {
    [paired, latest]
        .into_iter()
        .flatten()
        .find(|w| w.takes_txp(now))
        .map(|w| w.n)
}

/// Start and end of Tournament `n` opened at `now` with `secs` of length, when `latest` Tournaments
/// were opened before it and the previous one (number `latest`) ended at `prev_end`.
pub fn next_window(
    n: u64,
    latest: u64,
    prev_end: Option<i64>,
    now: i64,
    secs: i64,
) -> CoreResult<(i64, i64)> {
    if latest.checked_add(1) != Some(n) {
        return Err(CoreError::TournamentNotNext);
    }
    let start = match (n, prev_end) {
        (1, _) => now,
        (_, Some(end)) if now >= end => end,
        (_, Some(_)) => return Err(CoreError::TournamentNotEnded),
        (_, None) => return Err(CoreError::TournamentNotNext),
    };
    let end = start.checked_add(secs).ok_or(CoreError::Math)?;
    Ok((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: i64 = 3_600;
    const T7_END: i64 = 1_800_000_000;

    fn t(n: u64, end: i64) -> Window {
        Window {
            n,
            start: end - 7 * 24 * HOUR,
            end,
            seal_grace_secs: HOUR,
        }
    }

    #[test]
    fn a_settle_credits_the_pairing_tournament_until_its_seal_grace_ends() {
        let t7 = t(7, T7_END);
        let t8 = t(8, T7_END + 7 * 24 * HOUR);
        assert_eq!(credited(Some(t7), Some(t8), T7_END - 1), Some(7));
        assert_eq!(credited(Some(t7), Some(t8), T7_END + HOUR - 1), Some(7));
    }

    #[test]
    fn a_settle_after_the_seal_grace_credits_the_latest_tournament() {
        let t7 = t(7, T7_END);
        let t8 = t(8, T7_END + 7 * 24 * HOUR);
        assert_eq!(credited(Some(t7), Some(t8), T7_END + HOUR), Some(8));
    }

    #[test]
    fn with_no_tournament_taking_txp_the_settle_waits_for_the_next_one() {
        let t7 = t(7, T7_END);
        assert_eq!(credited(Some(t7), Some(t7), T7_END + HOUR), None);
        assert_eq!(credited(None, None, T7_END), None);
    }

    #[test]
    fn purchases_go_to_the_tournament_between_its_start_and_end() {
        let t7 = t(7, T7_END);
        assert!(t7.sells(T7_END - 1));
        assert!(!t7.sells(T7_END));
        assert!(!t7.sells(t7.start - 1));
    }

    #[test]
    fn tournaments_open_in_order_each_starting_where_the_last_ended() {
        assert_eq!(next_window(1, 0, None, 100, HOUR), Ok((100, 100 + HOUR)));
        assert_eq!(
            next_window(8, 7, Some(T7_END), T7_END + 5, HOUR),
            Ok((T7_END, T7_END + HOUR))
        );
        assert_eq!(
            next_window(8, 7, Some(T7_END), T7_END - 1, HOUR),
            Err(CoreError::TournamentNotEnded)
        );
        assert_eq!(
            next_window(9, 7, Some(T7_END), T7_END + 5, HOUR),
            Err(CoreError::TournamentNotNext)
        );
        assert_eq!(
            next_window(7, 7, Some(T7_END), T7_END + 5, HOUR),
            Err(CoreError::TournamentNotNext)
        );
    }

    #[test]
    fn shards_split_accounts_by_the_first_four_bits() {
        assert_eq!(shard_of(&[0x00; 32]), 0);
        assert_eq!(shard_of(&[0x1f; 32]), 1);
        assert_eq!(shard_of(&[0xff; 32]), 15);
    }
}
