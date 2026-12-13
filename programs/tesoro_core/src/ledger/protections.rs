//! A Player's Protections (ADR 0012 and CONTEXT.md): rules the Player sets on their own play.
//!
//! One `Protections` value lives in one account per Player Account (`["protections", account]`).
//! It holds the Entry Limit, the end of a Break and the end of a Self-Exclusion (unix seconds,
//! zero = none); `reserved` keeps the serialized size fixed for later rules.
//!
//! All times are unix seconds. Gema amounts are base units (`GEMA` per Gema).

use super::*;
use anchor_lang::prelude::{borsh, AnchorDeserialize, AnchorSerialize};

/// Length of the period an Entry Limit counts over.
pub const ENTRY_LIMIT_PERIOD_SECS: i64 = 7 * 24 * 60 * 60;
/// Wait before a raised Entry Limit (or removing it) takes effect.
pub const ENTRY_LIMIT_RAISE_WAIT_SECS: i64 = 24 * 60 * 60;
/// Bytes kept free in `Protections` for later rules.
pub const PROTECTIONS_RESERVED: usize = 48;
pub const BREAK_MAX_DAYS: u16 = 42;
pub const SELF_EXCLUSION_MIN_MONTHS: u16 = 6;
/// Longest Self-Exclusion one call can set (5 years); a later call can extend it.
pub const SELF_EXCLUSION_MAX_MONTHS: u16 = 60;
pub const DAY_SECS: i64 = 24 * 60 * 60;
/// A Self-Exclusion month is 30 days.
pub const MONTH_SECS: i64 = 30 * DAY_SECS;

/// The Gemas a Player may enter in one period. Zero is off.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub struct EntryLimit {
    /// The limit in force, before any due raise (zero = off).
    pub gemas: u64,
    /// A raise waiting for `pending_at` (zero `pending_at` = none). A pending zero means "off".
    pub pending_gemas: u64,
    pub pending_at: i64,
    /// When the current period began (zero = no entry counted yet) and the Gemas entered in it.
    pub window_start: i64,
    pub window_used: u64,
}

fn cap(limit: u64) -> u64 {
    if limit == 0 {
        u64::MAX
    } else {
        limit
    }
}

impl EntryLimit {
    pub const SPACE: usize = 8 + 8 + 8 + 8 + 8;

    /// The limit in force at `now` (zero = off): a pending raise counts once it is due.
    pub fn effective(&self, now: i64) -> u64 {
        if self.pending_at != 0 && now >= self.pending_at {
            self.pending_gemas
        } else {
            self.gemas
        }
    }

    fn settled(&self, now: i64) -> Self {
        let mut s = *self;
        s.gemas = self.effective(now);
        if self.pending_at != 0 && now >= self.pending_at {
            s.pending_gemas = 0;
            s.pending_at = 0;
        }
        s
    }

    /// Gemas entered in the period that contains `now` (zero once that period is over).
    pub fn used(&self, now: i64) -> u64 {
        match self.window_start.checked_add(ENTRY_LIMIT_PERIOD_SECS) {
            Some(end) if self.window_start != 0 && now < end => self.window_used,
            _ => 0,
        }
    }

    /// Lowering applies at once (and drops a pending raise); a raise, including removing the
    /// limit (`gemas` zero), applies `ENTRY_LIMIT_RAISE_WAIT_SECS` later. Setting the pending value
    /// again keeps its timer; setting the value in force cancels the raise.
    pub fn set_limit(&mut self, now: i64, gemas: u64) -> CoreResult<()> {
        let mut next = self.settled(now);
        if next.pending_at != 0 && gemas == next.pending_gemas {
            *self = next;
            return Ok(());
        }
        if cap(gemas) > cap(next.gemas) {
            next.pending_gemas = gemas;
            next.pending_at = now
                .checked_add(ENTRY_LIMIT_RAISE_WAIT_SECS)
                .ok_or(CoreError::Math)?;
        } else {
            next.gemas = gemas;
            next.pending_gemas = 0;
            next.pending_at = 0;
        }
        *self = next;
        Ok(())
    }

    /// Counts an entry of `gemas` at `now`, or refuses it. With no limit in force nothing is counted.
    pub fn record_entry(&mut self, now: i64, gemas: u64) -> CoreResult<()> {
        let mut next = self.settled(now);
        if next.gemas != 0 {
            let period_end = next
                .window_start
                .checked_add(ENTRY_LIMIT_PERIOD_SECS)
                .ok_or(CoreError::Math)?;
            if next.window_start == 0 || now >= period_end {
                next.window_start = now;
                next.window_used = 0;
            }
            let used = next.window_used.checked_add(gemas).ok_or(CoreError::Math)?;
            if used > next.gemas {
                return Err(CoreError::EntryLimitReached);
            }
            next.window_used = used;
        }
        *self = next;
        Ok(())
    }

    /// [`record_entry`](Self::record_entry), returning the start of the period the entry counts
    /// in (`None`: no limit in force, nothing counted), so it can be released.
    pub fn count_entry(&mut self, now: i64, gemas: u64) -> CoreResult<Option<i64>> {
        self.record_entry(now, gemas)?;
        Ok((self.gemas != 0).then_some(self.window_start))
    }

    /// Gives back an entry that never ran (a step-off before departure), if the period it was
    /// counted in (`period_start`) is still the current one; a later period never counted it.
    pub fn release_entry(&mut self, now: i64, gemas: u64, period_start: i64) {
        if self.window_start == period_start && self.used(now) > 0 {
            self.window_used = self.window_used.saturating_sub(gemas);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, AnchorSerialize, AnchorDeserialize)]
pub struct Protections {
    pub entry_limit: EntryLimit,
    /// A Break: no Match entries and no Gema purchases until this time.
    pub break_until: i64,
    /// A Self-Exclusion: no Match entries and no Gema purchases until this time (longer than a Break).
    pub self_exclusion_until: i64,
    pub reserved: [u8; PROTECTIONS_RESERVED],
}

impl Default for Protections {
    fn default() -> Self {
        Self {
            entry_limit: EntryLimit::default(),
            break_until: 0,
            self_exclusion_until: 0,
            reserved: [0; PROTECTIONS_RESERVED],
        }
    }
}

impl Protections {
    pub const SPACE: usize = EntryLimit::SPACE + 8 + 8 + PROTECTIONS_RESERVED;

    pub fn on_break(&self, now: i64) -> bool {
        now < self.break_until
    }

    pub fn self_excluded(&self, now: i64) -> bool {
        now < self.self_exclusion_until
    }

    /// Refuses Match entries and Gema purchases during a Break or Self-Exclusion.
    pub fn check_play(&self, now: i64) -> CoreResult<()> {
        if self.self_excluded(now) {
            return Err(CoreError::SelfExcluded);
        }
        if self.on_break(now) {
            return Err(CoreError::OnBreak);
        }
        Ok(())
    }

    /// True while a Break or Self-Exclusion is in force (what clean-up looks at).
    pub fn away(&self, now: i64) -> bool {
        self.on_break(now) || self.self_excluded(now)
    }

    fn lengthen(current: i64, now: i64, secs: i64) -> CoreResult<i64> {
        let end = now.checked_add(secs).ok_or(CoreError::Math)?;
        if end < current {
            return Err(CoreError::ProtectionCannotShorten);
        }
        Ok(end)
    }

    /// Starts a Break of `days` from `now`, or extends the one running. Never ends it earlier.
    pub fn set_break(&mut self, now: i64, days: u16) -> CoreResult<()> {
        if days == 0 || days > BREAK_MAX_DAYS {
            return Err(CoreError::InvalidBreak);
        }
        let span = i64::from(days)
            .checked_mul(DAY_SECS)
            .ok_or(CoreError::Math)?;
        self.break_until = Self::lengthen(self.break_until, now, span)?;
        Ok(())
    }

    /// Starts a Self-Exclusion of `months` (30 days each) from `now`, or extends the one running.
    pub fn set_self_exclusion(&mut self, now: i64, months: u16) -> CoreResult<()> {
        if !(SELF_EXCLUSION_MIN_MONTHS..=SELF_EXCLUSION_MAX_MONTHS).contains(&months) {
            return Err(CoreError::InvalidSelfExclusion);
        }
        let span = i64::from(months)
            .checked_mul(MONTH_SECS)
            .ok_or(CoreError::Math)?;
        self.self_exclusion_until = Self::lengthen(self.self_exclusion_until, now, span)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: i64 = 1_800_000_000;
    const DAY: i64 = 24 * 60 * 60;
    const WEEK: i64 = 7 * DAY;

    #[test]
    fn no_entry_limit_counts_nothing_and_refuses_nothing() {
        let mut l = EntryLimit::default();
        l.record_entry(T, 2_500).unwrap();
        assert_eq!(l, EntryLimit::default());
        assert_eq!(l.effective(T), 0);
    }

    #[test]
    fn entries_count_in_a_period_until_the_limit_is_reached() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 1_500).unwrap();
        assert_eq!(l.effective(T), 1_500);
        l.record_entry(T, 500).unwrap();
        l.record_entry(T + DAY, 1_000).unwrap();
        assert_eq!(l.used(T + DAY), 1_500);
        assert_eq!(
            l.record_entry(T + 2 * DAY, 500),
            Err(CoreError::EntryLimitReached)
        );
        assert_eq!(l.used(T + 2 * DAY), 1_500);
    }

    #[test]
    fn an_entry_over_the_limit_changes_nothing() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 1_000).unwrap();
        let before = l;
        assert_eq!(l.record_entry(T, 2_500), Err(CoreError::EntryLimitReached));
        assert_eq!(l, before);
    }

    #[test]
    fn the_period_resets_exactly_seven_days_after_it_began() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 1_000).unwrap();
        l.record_entry(T, 1_000).unwrap();
        assert_eq!(
            l.record_entry(T + WEEK - 1, 500),
            Err(CoreError::EntryLimitReached)
        );
        assert_eq!(l.used(T + WEEK - 1), 1_000);
        assert_eq!(l.used(T + WEEK), 0);
        l.record_entry(T + WEEK, 1_000).unwrap();
        assert_eq!((l.window_start, l.window_used), (T + WEEK, 1_000));
    }

    #[test]
    fn a_counted_entry_names_its_period_and_stepping_off_in_it_gives_the_gemas_back() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 1_000).unwrap();
        assert_eq!(l.count_entry(T + 10, 500), Ok(Some(T + 10)));
        assert_eq!(l.count_entry(T + 20, 500), Ok(Some(T + 10)));
        assert_eq!(
            l.count_entry(T + 30, 500),
            Err(CoreError::EntryLimitReached)
        );
        l.release_entry(T + 40, 500, T + 10);
        assert_eq!(l.used(T + 40), 500);
        assert_eq!(l.count_entry(T + 50, 500), Ok(Some(T + 10)));
    }

    #[test]
    fn no_limit_counts_no_period_and_a_release_from_a_past_period_changes_nothing() {
        let mut l = EntryLimit::default();
        assert_eq!(l.count_entry(T, 500), Ok(None));
        l.set_limit(T, 1_000).unwrap();
        assert_eq!(l.count_entry(T, 500), Ok(Some(T)));
        // the period ended and a new one began: the old entry is no longer in it
        assert_eq!(l.count_entry(T + WEEK, 1_000), Ok(Some(T + WEEK)));
        l.release_entry(T + WEEK + 1, 500, T);
        assert_eq!(l.used(T + WEEK + 1), 1_000);
        // a release never goes below zero
        l.release_entry(T + WEEK + 2, 5_000, T + WEEK);
        assert_eq!(l.used(T + WEEK + 2), 0);
    }

    #[test]
    fn lowering_the_entry_limit_works_at_once_even_below_what_is_used() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 2_500).unwrap();
        l.record_entry(T, 1_000).unwrap();
        l.set_limit(T + 1, 500).unwrap();
        assert_eq!(l.effective(T + 1), 500);
        assert_eq!(
            l.record_entry(T + 2, 500),
            Err(CoreError::EntryLimitReached)
        );
    }

    #[test]
    fn a_raised_entry_limit_waits_a_day() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 500).unwrap();
        l.set_limit(T + 10, 2_500).unwrap();
        assert_eq!(l.effective(T + 10), 500);
        assert_eq!(l.effective(T + 10 + DAY - 1), 500);
        assert_eq!(l.effective(T + 10 + DAY), 2_500);
        assert_eq!(
            l.record_entry(T + 10 + DAY - 1, 1_000),
            Err(CoreError::EntryLimitReached)
        );
        l.record_entry(T + 10 + DAY, 1_000).unwrap();
    }

    #[test]
    fn removing_the_entry_limit_is_a_raise_and_waits_a_day() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 500).unwrap();
        l.set_limit(T, 0).unwrap();
        assert_eq!(l.effective(T + DAY - 1), 500);
        assert_eq!(l.effective(T + DAY), 0);
        l.record_entry(T + DAY, 2_500).unwrap();
        l.record_entry(T + DAY + 1, 2_500).unwrap();
    }

    #[test]
    fn setting_a_first_limit_applies_at_once() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 1_000).unwrap();
        assert_eq!(l.effective(T), 1_000);
        assert_eq!(l.pending_at, 0);
    }

    #[test]
    fn lowering_or_restating_the_limit_cancels_a_pending_raise() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 1_000).unwrap();
        l.set_limit(T + 10, 2_500).unwrap();
        l.set_limit(T + 20, 500).unwrap();
        assert_eq!((l.pending_at, l.effective(T + 9 * DAY)), (0, 500));
        let mut m = EntryLimit::default();
        m.set_limit(T, 1_000).unwrap();
        m.set_limit(T + 10, 2_500).unwrap();
        m.set_limit(T + 20, 1_000).unwrap();
        assert_eq!((m.pending_at, m.effective(T + 9 * DAY)), (0, 1_000));
    }

    #[test]
    fn setting_the_pending_entry_raise_again_keeps_its_timer() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 500).unwrap();
        l.set_limit(T + 5, 1_000).unwrap();
        let before = l;
        l.set_limit(T + 100, 1_000).unwrap();
        assert_eq!(l, before);
    }

    #[test]
    fn a_due_entry_raise_is_settled_before_the_next_change() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 500).unwrap();
        l.set_limit(T, 2_500).unwrap();
        l.set_limit(T + 2 * DAY, 1_000).unwrap();
        assert_eq!((l.effective(T + 2 * DAY), l.pending_at), (1_000, 0));
    }

    #[test]
    fn lowering_a_removed_limit_is_a_lowering() {
        let mut l = EntryLimit::default();
        l.set_limit(T, 500).unwrap();
        l.set_limit(T, 0).unwrap();
        l.set_limit(T + 2 * DAY, 1_000).unwrap();
        assert_eq!((l.effective(T + 2 * DAY), l.pending_at), (1_000, 0));
    }

    #[test]
    fn protections_keep_a_fixed_size_with_room_for_break_and_self_exclusion() {
        use anchor_lang::prelude::AnchorSerialize;
        let p = Protections::default();
        assert_eq!(p.try_to_vec().unwrap().len(), Protections::SPACE);
        assert_eq!((p.break_until, p.self_exclusion_until), (0, 0));
    }

    // --- Break and Self-Exclusion -------------------------------------------------------------------

    #[test]
    fn no_protection_blocks_anything() {
        let p = Protections::default();
        assert_eq!(p.check_play(T), Ok(()));
        assert!(!p.away(T));
    }

    #[test]
    fn a_break_blocks_play_until_it_ends() {
        let mut p = Protections::default();
        p.set_break(T, 3).unwrap();
        assert_eq!(p.break_until, T + 3 * DAY);
        assert_eq!(p.check_play(T + 3 * DAY - 1), Err(CoreError::OnBreak));
        assert!(p.away(T + 1));
        assert_eq!(p.check_play(T + 3 * DAY), Ok(()));
        assert!(!p.away(T + 3 * DAY));
    }

    #[test]
    fn a_self_exclusion_blocks_play_until_it_ends() {
        let mut p = Protections::default();
        p.set_self_exclusion(T, 6).unwrap();
        assert_eq!(p.self_exclusion_until, T + 180 * DAY);
        assert_eq!(p.check_play(T + 1), Err(CoreError::SelfExcluded));
        assert_eq!(p.check_play(T + 180 * DAY), Ok(()));
    }

    #[test]
    fn a_break_is_one_to_forty_two_days() {
        let mut p = Protections::default();
        assert_eq!(p.set_break(T, 0), Err(CoreError::InvalidBreak));
        assert_eq!(p.set_break(T, 43), Err(CoreError::InvalidBreak));
        p.set_break(T, 1).unwrap();
        p.set_break(T, 42).unwrap();
        assert_eq!(p.break_until, T + 42 * DAY);
    }

    #[test]
    fn a_self_exclusion_is_six_to_sixty_months() {
        let mut p = Protections::default();
        assert_eq!(
            p.set_self_exclusion(T, 5),
            Err(CoreError::InvalidSelfExclusion)
        );
        assert_eq!(
            p.set_self_exclusion(T, 61),
            Err(CoreError::InvalidSelfExclusion)
        );
        p.set_self_exclusion(T, 60).unwrap();
        assert_eq!(p.self_exclusion_until, T + 1_800 * DAY);
    }

    #[test]
    fn a_break_or_self_exclusion_cannot_end_earlier() {
        let mut p = Protections::default();
        p.set_break(T, 10).unwrap();
        let before = p;
        assert_eq!(
            p.set_break(T + DAY, 2),
            Err(CoreError::ProtectionCannotShorten)
        );
        assert_eq!(p, before);
        p.set_break(T + DAY, 10).unwrap();
        assert_eq!(p.break_until, T + 11 * DAY);
        p.set_self_exclusion(T, 12).unwrap();
        assert_eq!(
            p.set_self_exclusion(T + DAY, 6),
            Err(CoreError::ProtectionCannotShorten)
        );
    }

    #[test]
    fn a_new_break_can_follow_an_ended_one_and_is_independent_of_self_exclusion() {
        let mut p = Protections::default();
        p.set_break(T, 1).unwrap();
        p.set_break(T + 5 * DAY, 1).unwrap();
        assert_eq!(p.break_until, T + 6 * DAY);
        assert_eq!(p.self_exclusion_until, 0);
        p.set_self_exclusion(T, 6).unwrap();
        assert_eq!(p.break_until, T + 6 * DAY);
    }

    #[test]
    fn protections_keep_the_entry_limit_when_a_break_is_set() {
        let mut p = Protections::default();
        p.entry_limit.set_limit(T, 1_000).unwrap();
        p.set_break(T, 7).unwrap();
        assert_eq!(p.entry_limit.effective(T), 1_000);
    }
}
