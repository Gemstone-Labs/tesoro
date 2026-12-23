//! The Match lifecycle and its result table (spec "Matches").
//!
//! # The rules in one page
//!
//! * **States** `Open -> Active -> Closed`, one way. A settle or a refund closes the Match in one
//!   step, so a Match is paid out or refunded exactly once and never both.
//! * **Terms frozen at open.** Mode (public or private), entry, Game and build are fixed when the
//!   Match opens; the joiner passes the terms it accepts and a mismatch is refused.
//! * **Result table.** A public win burns both entries and gives the winner 100 TXP per Gema of
//!   the entry; a private win credits the winner both entries and no TXP; every outcome with no
//!   winner (draw, trivial draw, neither checked in, abandoned, refunded by the Game, the Game
//!   upgraded, cancelled before a join) refunds both entries with no TXP.
//! * **Settle before refund.** The Game's settle is accepted until the Match's `deadline`; an
//!   abandonment refund by anyone other than the Game only from that `deadline` on. The two never
//!   overlap, so a result the Game committed is never turned into a refund by a faster transaction.
//!   The Game may push `deadline` out (never past `deadline_abs`) while the Match is live.
//! * **Same build.** Once the Game's program is proven to hold other code than the Match opened
//!   under ([`Build::Changed`]), only a refund can happen, and anyone may start it. A deploy slot
//!   that moved with nothing proven ([`Build::NotRecorded`]) allows neither that refund nor a
//!   settle or join, until `refresh_listing` records the build.
//! * **Named opponent.** A private Match may name the one Account that can join it.
//! * **Opener away.** Anyone may withdraw an Open Match for an opener on a Break or
//!   Self-Excluded; a paired Match plays out.
//! * **Ids** come from the opener's Account and a counter that never goes back.

use super::*;
use anchor_lang::prelude::{borsh, AnchorDeserialize, AnchorSerialize};

/// A Match can never be settled or extended past this after it opened.
pub const MAX_MATCH_LIFETIME_SECS: i64 = 7 * 24 * 60 * 60;
/// Furthest an extension may push the deadline from now (never past the absolute one).
pub const MAX_EXTENSION_SECS: i64 = 7 * 24 * 60 * 60;
/// Receipt seed: `["v2", "settled", match]`.
pub const RECEIPT_SEED: &[u8] = b"settled";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LifecycleError {
    /// The Match is not in a state that allows this.
    InvalidStage,
    /// The deadline has passed: only a refund can happen.
    Expired,
    /// The deadline has not passed (and nothing else allows a refund).
    NotExpired,
    /// The Game's program changed since the Match opened: only a refund can happen.
    GameUpgraded,
    /// The Game's deploy slot moved and its build is not recorded yet.
    BuildNotRecorded,
    /// The Match names another Account as its opponent.
    NotOpponent,
    InvalidEntry,
    /// The joiner's terms differ from the Match's.
    TermsMismatch,
    SelfMatch,
    InvalidDeadline,
    Math,
}

pub type LcResult<T> = Result<T, LifecycleError>;

/// A Match id: the opener's Account and its counter value.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, AnchorSerialize, AnchorDeserialize,
)]
pub struct MatchId {
    pub opener: Key,
    pub n: u64,
}

/// Terms beyond the entry fixed at open.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub struct MatchMeta {
    /// A private Match (a Challenge): the winner takes both entries, no TXP.
    pub private: bool,
    /// A Game parameter (Hold'em speed, Trading Duel asset).
    pub asset: u8,
}

/// One entrant: the Player's Account and the seat key that plays the side (the wallet when it
/// named none). `limit_from` is the start of the Entry Limit period the entry counted in (zero:
/// not counted), so a refund can give it back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub struct Party {
    pub player: Key,
    pub signer: Key,
    pub limit_from: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, AnchorSerialize, AnchorDeserialize)]
pub enum Stage {
    Open,
    Active,
    Closed,
}

/// How a Match ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, AnchorSerialize, AnchorDeserialize)]
pub enum RunKind {
    /// A side won (0 = opener, 1 = joiner).
    Win { winner: u8 },
    /// The Game reported that nobody won (neither checked in, both idle, a trivial draw).
    NoShow,
    /// The Game reported a draw.
    Draw,
    /// The opener withdrew before anyone joined.
    Cancelled,
    /// Refunded by anyone after the deadline.
    Abandoned,
    /// The Game's program changed since the Match opened.
    GameUpgraded,
    /// Refunded by the Game: a Match it never played (a void run, a table that never ran).
    ByGame,
    /// A many-seat ride ended with its last one to three off placed: every entry burned.
    Placed,
}

impl RunKind {
    /// The kind as one byte (events, the many-seat record).
    pub fn code(self) -> u8 {
        match self {
            RunKind::Win { .. } => 0,
            RunKind::NoShow => 1,
            RunKind::Draw => 2,
            RunKind::Cancelled => 3,
            RunKind::Abandoned => 4,
            RunKind::GameUpgraded => 5,
            RunKind::ByGame => 6,
            RunKind::Placed => 7,
        }
    }

    /// The kind a code stands for, for every kind but `Win` (its code carries no winner).
    pub fn from_code(code: u8) -> Option<Self> {
        Some(match code {
            1 => RunKind::NoShow,
            2 => RunKind::Draw,
            3 => RunKind::Cancelled,
            4 => RunKind::Abandoned,
            5 => RunKind::GameUpgraded,
            6 => RunKind::ByGame,
            7 => RunKind::Placed,
            _ => return None,
        })
    }

    /// A Match that never played gives the entries back to the Entry Limit. A played Match (a win,
    /// a draw, a no-show the table recorded) stays counted.
    pub fn releases_entry(self) -> bool {
        matches!(
            self,
            RunKind::Cancelled | RunKind::Abandoned | RunKind::GameUpgraded | RunKind::ByGame
        )
    }
}

/// What the Game reports through `settle_match`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Winner(u8),
    Draw,
    NoShow,
}

/// Who asks for a refund.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefundBy {
    Game,
    Opener,
    /// Anyone, for an opener who is on a Break or Self-Excluded.
    OpenerAway,
    Anyone,
}

/// What closing a Match does to the Accounts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Payout {
    pub kind: RunKind,
    /// Gemas credited back to each side's Account (side 0 = opener).
    pub credit: [u64; 2],
    /// TXP the winner earns (public wins only).
    pub txp: u64,
}

impl Payout {
    pub fn winner(&self) -> Option<u8> {
        match self.kind {
            RunKind::Win { winner } => Some(winner),
            _ => None,
        }
    }
}

/// Written when a Match closes: proof, in core, that its outcome is final.
#[derive(Debug, Clone, Copy, PartialEq, Eq, AnchorSerialize, AnchorDeserialize)]
pub struct Receipt {
    pub id: MatchId,
    pub kind: RunKind,
    pub at: i64,
}

/// The terms a joiner accepts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Terms {
    pub game: Key,
    pub entry: u64,
    pub private: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, AnchorSerialize, AnchorDeserialize)]
pub struct MatchRecord {
    pub id: MatchId,
    pub meta: MatchMeta,
    pub game: Key,
    pub settle_authority: Key,
    /// The Game program's deploy slot when the Match opened.
    pub deploy_slot: u64,
    /// The entry of each side, in Gema base units.
    pub entry: u64,
    pub opened_at: i64,
    /// The Game settles before this; anyone refunds from it on (extendable, never past
    /// `deadline_abs`).
    pub deadline: i64,
    /// Fixed at open: no extension moves past it.
    pub deadline_abs: i64,
    pub a: Party,
    pub b: Option<Party>,
    /// When the joiner joined (zero while Open).
    pub paired_at: i64,
    /// The Tournament current when the Match was paired (zero while Open, or none opened yet).
    pub tournament: u64,
    stage: Stage,
    kind: Option<RunKind>,
}

impl MatchRecord {
    pub const SPACE: usize = 40 + 2 + 32 + 32 + 8 + 8 + 8 + 8 + 8 + 72 + 73 + 8 + 8 + 1 + 3;

    /// Opens a Match with the first entrant. `entry` must be on the ladder.
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        id: MatchId,
        meta: MatchMeta,
        game: Key,
        settle_authority: Key,
        deploy_slot: u64,
        entry: u64,
        a: Party,
        now: i64,
    ) -> LcResult<Self> {
        if !is_ladder_entry(entry) {
            return Err(LifecycleError::InvalidEntry);
        }
        let deadline = now
            .checked_add(MATCH_TIMEOUT_SECS)
            .ok_or(LifecycleError::Math)?;
        let deadline_abs = now
            .checked_add(MAX_MATCH_LIFETIME_SECS)
            .ok_or(LifecycleError::Math)?;
        Ok(Self {
            id,
            meta,
            game,
            settle_authority,
            deploy_slot,
            entry,
            opened_at: now,
            deadline,
            deadline_abs,
            a,
            b: None,
            paired_at: 0,
            tournament: 0,
            stage: Stage::Open,
            kind: None,
        })
    }

    pub fn stage(&self) -> Stage {
        self.stage
    }

    /// How the Match ended, once Closed.
    pub fn kind(&self) -> Option<RunKind> {
        self.kind
    }

    /// The second entrant joins on the terms it accepts; when the Match names an opponent
    /// (`reserved_for`), only that Account. The deadline restarts from the join, and the Tournament
    /// current now is stored.
    pub fn join(
        &mut self,
        b: Party,
        terms: Terms,
        reserved_for: Option<Key>,
        tournament: u64,
        now: i64,
    ) -> LcResult<()> {
        if self.stage != Stage::Open {
            return Err(LifecycleError::InvalidStage);
        }
        if now >= self.deadline {
            return Err(LifecycleError::Expired);
        }
        if terms.game != self.game
            || terms.entry != self.entry
            || terms.private != self.meta.private
        {
            return Err(LifecycleError::TermsMismatch);
        }
        if b.player == self.a.player {
            return Err(LifecycleError::SelfMatch);
        }
        if reserved_for.is_some_and(|opponent| opponent != b.player) {
            return Err(LifecycleError::NotOpponent);
        }
        let deadline = now
            .checked_add(MATCH_TIMEOUT_SECS)
            .ok_or(LifecycleError::Math)?
            .min(self.deadline_abs);
        self.b = Some(b);
        self.deadline = deadline;
        self.paired_at = now;
        self.tournament = tournament;
        self.stage = Stage::Active;
        Ok(())
    }

    /// The Game's result. Accepted only while the Match is Active, before its deadline, on the
    /// build it opened under.
    pub fn settle(&mut self, outcome: Outcome, build: Build, now: i64) -> LcResult<Payout> {
        if self.stage != Stage::Active {
            return Err(LifecycleError::InvalidStage);
        }
        match build {
            Build::Same => {}
            Build::Changed => return Err(LifecycleError::GameUpgraded),
            Build::NotRecorded => return Err(LifecycleError::BuildNotRecorded),
        }
        if now >= self.deadline {
            return Err(LifecycleError::Expired);
        }
        let payout = match outcome {
            Outcome::Winner(w) if w <= 1 => self.win(w)?,
            Outcome::Winner(_) => return Err(LifecycleError::InvalidStage),
            Outcome::Draw => self.refunded(RunKind::Draw)?,
            Outcome::NoShow => self.refunded(RunKind::NoShow)?,
        };
        self.close(payout.kind);
        Ok(payout)
    }

    /// A refund. The Game may refund an Open or Active Match at any time; the opener may withdraw
    /// an Open one, and so may anyone for an opener who is away; anyone may refund once the
    /// deadline has passed, or at once when the Game's build is proven changed. None of the first
    /// three depends on the build.
    pub fn refund(&mut self, by: RefundBy, build: Build, now: i64) -> LcResult<Payout> {
        let kind = match (self.stage, by) {
            (Stage::Closed, _) => return Err(LifecycleError::InvalidStage),
            (_, RefundBy::Game) => RunKind::ByGame,
            (Stage::Open, RefundBy::Opener | RefundBy::OpenerAway) => RunKind::Cancelled,
            _ if build == Build::Changed => RunKind::GameUpgraded,
            _ if now >= self.deadline => RunKind::Abandoned,
            _ => return Err(LifecycleError::NotExpired),
        };
        let payout = self.refunded(kind)?;
        self.close(kind);
        Ok(payout)
    }

    /// The Game moves the deadline out while the Match is live: never earlier, at most
    /// `MAX_EXTENSION_SECS` from now and never past `deadline_abs`.
    pub fn extend_deadline(&mut self, new_deadline: i64, now: i64) -> LcResult<()> {
        if !matches!(self.stage, Stage::Open | Stage::Active) {
            return Err(LifecycleError::InvalidStage);
        }
        if now >= self.deadline {
            return Err(LifecycleError::Expired);
        }
        let furthest = now
            .saturating_add(MAX_EXTENSION_SECS)
            .min(self.deadline_abs);
        if new_deadline < self.deadline || new_deadline > furthest {
            return Err(LifecycleError::InvalidDeadline);
        }
        self.deadline = new_deadline;
        Ok(())
    }

    fn win(&self, winner: u8) -> LcResult<Payout> {
        let kind = RunKind::Win { winner };
        if self.meta.private {
            let pot = self.entry.checked_mul(2).ok_or(LifecycleError::Math)?;
            let mut credit = [0; 2];
            *credit
                .get_mut(usize::from(winner))
                .ok_or(LifecycleError::InvalidStage)? = pot;
            return Ok(Payout {
                kind,
                credit,
                txp: 0,
            });
        }
        let txp =
            tournament_rules::public_win_txp(self.entry / GEMA).ok_or(LifecycleError::Math)?;
        Ok(Payout {
            kind,
            credit: [0; 2],
            txp,
        })
    }

    fn refunded(&self, kind: RunKind) -> LcResult<Payout> {
        let joined = if self.b.is_some() { self.entry } else { 0 };
        Ok(Payout {
            kind,
            credit: [self.entry, joined],
            txp: 0,
        })
    }

    fn close(&mut self, kind: RunKind) {
        self.stage = Stage::Closed;
        self.kind = Some(kind);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: i64 = 1_800_000_000;
    const ANA: Key = [1; 32];
    const BEN: Key = [2; 32];
    const GAME: Key = [9; 32];

    fn party(player: Key) -> Party {
        Party {
            player,
            signer: player,
            limit_from: 0,
        }
    }

    fn opened(private: bool, entry: u64) -> MatchRecord {
        MatchRecord::open(
            MatchId { opener: ANA, n: 0 },
            MatchMeta { private, asset: 0 },
            GAME,
            [8; 32],
            100,
            entry,
            party(ANA),
            T,
        )
        .unwrap()
    }

    fn terms(private: bool, entry: u64) -> Terms {
        Terms {
            game: GAME,
            entry,
            private,
        }
    }

    fn joined(private: bool, entry: u64) -> MatchRecord {
        let mut m = opened(private, entry);
        m.join(party(BEN), terms(private, entry), None, 7, T + 10)
            .unwrap();
        m
    }

    const FIVE: u64 = 5 * GEMA;

    #[test]
    fn a_public_win_burns_both_entries_and_gives_the_winner_100_txp_per_gema() {
        let mut m = joined(false, FIVE);
        let p = m.settle(Outcome::Winner(0), Build::Same, T + 60).unwrap();
        assert_eq!(p.credit, [0, 0]);
        assert_eq!(p.txp, 500);
        assert_eq!(p.winner(), Some(0));
        assert_eq!(m.stage(), Stage::Closed);
        assert_eq!(m.tournament, 7);
    }

    #[test]
    fn public_wins_at_1_5_and_10_gemas_earn_100_500_and_1000_txp() {
        for (gemas, txp) in [(1, 100), (5, 500), (10, 1_000)] {
            let mut m = joined(false, gemas * GEMA);
            assert_eq!(
                m.settle(Outcome::Winner(1), Build::Same, T + 60)
                    .unwrap()
                    .txp,
                txp
            );
        }
    }

    #[test]
    fn a_private_win_credits_the_winner_both_entries_and_no_txp() {
        let mut m = joined(true, FIVE);
        let p = m.settle(Outcome::Winner(1), Build::Same, T + 60).unwrap();
        assert_eq!(p.credit, [0, 10 * GEMA]);
        assert_eq!(p.txp, 0);
    }

    #[test]
    fn a_draw_or_a_no_show_refunds_both_entries_in_both_modes() {
        for private in [false, true] {
            for outcome in [Outcome::Draw, Outcome::NoShow] {
                let mut m = joined(private, FIVE);
                let p = m.settle(outcome, Build::Same, T + 60).unwrap();
                assert_eq!(p.credit, [FIVE, FIVE]);
                assert_eq!(p.txp, 0);
                assert_eq!(p.winner(), None);
            }
        }
    }

    #[test]
    fn every_refund_returns_both_entries_with_no_txp() {
        let mut by_game = joined(false, FIVE);
        let p = by_game.refund(RefundBy::Game, Build::Same, T + 60).unwrap();
        assert_eq!(
            (p.kind, p.credit, p.txp),
            (RunKind::ByGame, [FIVE, FIVE], 0)
        );

        let mut abandoned = joined(false, FIVE);
        let p = abandoned
            .refund(RefundBy::Anyone, Build::Same, abandoned.deadline)
            .unwrap();
        assert_eq!((p.kind, p.credit), (RunKind::Abandoned, [FIVE, FIVE]));

        let mut upgraded = joined(false, FIVE);
        let p = upgraded
            .refund(RefundBy::Anyone, Build::Changed, T + 60)
            .unwrap();
        assert_eq!((p.kind, p.credit), (RunKind::GameUpgraded, [FIVE, FIVE]));
    }

    #[test]
    fn the_opener_may_withdraw_only_before_a_join() {
        let mut m = opened(false, FIVE);
        let p = m.refund(RefundBy::Opener, Build::Same, T + 1).unwrap();
        assert_eq!((p.kind, p.credit), (RunKind::Cancelled, [FIVE, 0]));
        let mut m = joined(false, FIVE);
        assert_eq!(
            m.refund(RefundBy::Opener, Build::Same, T + 60),
            Err(LifecycleError::NotExpired)
        );
    }

    #[test]
    fn at_the_deadline_the_settle_is_refused_and_the_refund_accepted() {
        let mut m = joined(false, FIVE);
        let deadline = m.deadline;
        // one second before: the Game's settle wins, an outsider's refund is refused
        let mut early = m;
        assert_eq!(
            early.refund(RefundBy::Anyone, Build::Same, deadline - 1),
            Err(LifecycleError::NotExpired)
        );
        assert!(early
            .settle(Outcome::Winner(0), Build::Same, deadline - 1)
            .is_ok());
        assert_eq!(
            early.refund(RefundBy::Anyone, Build::Same, deadline),
            Err(LifecycleError::InvalidStage)
        );
        // at the deadline: the refund wins, the settle is refused
        assert_eq!(
            m.settle(Outcome::Winner(0), Build::Same, deadline),
            Err(LifecycleError::Expired)
        );
        assert!(m.refund(RefundBy::Anyone, Build::Same, deadline).is_ok());
        assert_eq!(
            m.settle(Outcome::Winner(0), Build::Same, deadline),
            Err(LifecycleError::InvalidStage)
        );
    }

    #[test]
    fn a_match_on_a_changed_build_can_only_be_refunded() {
        let mut m = joined(false, FIVE);
        assert_eq!(
            m.settle(Outcome::Winner(0), Build::Changed, T + 60),
            Err(LifecycleError::GameUpgraded)
        );
        assert!(m.refund(RefundBy::Anyone, Build::Changed, T + 60).is_ok());
    }

    #[test]
    fn a_build_nobody_recorded_allows_neither_a_settle_nor_an_early_refund() {
        let mut m = joined(false, FIVE);
        assert_eq!(
            m.settle(Outcome::Winner(0), Build::NotRecorded, T + 60),
            Err(LifecycleError::BuildNotRecorded)
        );
        assert_eq!(
            m.refund(RefundBy::Anyone, Build::NotRecorded, T + 60),
            Err(LifecycleError::NotExpired)
        );
        // the refunds that never depended on the build still go through
        let deadline = m.deadline;
        assert!(joined(false, FIVE)
            .refund(RefundBy::Game, Build::NotRecorded, T + 60)
            .is_ok());
        assert!(opened(false, FIVE)
            .refund(RefundBy::Opener, Build::NotRecorded, T + 1)
            .is_ok());
        let p = m
            .refund(RefundBy::Anyone, Build::NotRecorded, deadline)
            .unwrap();
        assert_eq!(p.kind, RunKind::Abandoned);
    }

    #[test]
    fn anyone_withdraws_an_open_match_for_an_opener_who_is_away_and_a_paired_one_plays_out() {
        let mut m = opened(false, FIVE);
        let p = m
            .refund(RefundBy::OpenerAway, Build::NotRecorded, T + 1)
            .unwrap();
        assert_eq!((p.kind, p.credit), (RunKind::Cancelled, [FIVE, 0]));
        let mut m = joined(false, FIVE);
        assert_eq!(
            m.refund(RefundBy::OpenerAway, Build::Same, T + 60),
            Err(LifecycleError::NotExpired)
        );
        assert!(m.settle(Outcome::Winner(1), Build::Same, T + 60).is_ok());
    }

    #[test]
    fn a_match_that_names_an_opponent_is_joined_only_by_that_account() {
        const EVE: Key = [3; 32];
        let mut m = opened(true, FIVE);
        assert_eq!(
            m.join(party(EVE), terms(true, FIVE), Some(BEN), 1, T + 1),
            Err(LifecycleError::NotOpponent)
        );
        assert_eq!(m.stage(), Stage::Open);
        assert!(m
            .join(party(BEN), terms(true, FIVE), Some(BEN), 1, T + 1)
            .is_ok());
    }

    #[test]
    fn the_joiner_must_accept_the_matchs_exact_terms() {
        let mut m = opened(false, FIVE);
        let wrong = [
            terms(true, FIVE),
            terms(false, GEMA),
            Terms {
                game: [7; 32],
                entry: FIVE,
                private: false,
            },
        ];
        for t in wrong {
            assert_eq!(
                m.join(party(BEN), t, None, 1, T + 1),
                Err(LifecycleError::TermsMismatch)
            );
        }
        assert_eq!(
            m.join(party(ANA), terms(false, FIVE), None, 1, T + 1),
            Err(LifecycleError::SelfMatch)
        );
        assert!(m
            .join(party(BEN), terms(false, FIVE), None, 1, T + 1)
            .is_ok());
    }

    #[test]
    fn entries_must_be_on_the_ladder() {
        for entry in [0, 100, 2 * GEMA, 500 * GEMA] {
            assert_eq!(
                MatchRecord::open(
                    MatchId { opener: ANA, n: 0 },
                    MatchMeta::default(),
                    GAME,
                    GAME,
                    0,
                    entry,
                    party(ANA),
                    T
                ),
                Err(LifecycleError::InvalidEntry)
            );
        }
    }

    #[test]
    fn a_settle_needs_a_joiner_and_happens_once() {
        let mut m = opened(false, FIVE);
        assert_eq!(
            m.settle(Outcome::Winner(0), Build::Same, T + 1),
            Err(LifecycleError::InvalidStage)
        );
        let mut m = joined(false, FIVE);
        m.settle(Outcome::Winner(0), Build::Same, T + 60).unwrap();
        assert_eq!(
            m.settle(Outcome::Winner(1), Build::Same, T + 61),
            Err(LifecycleError::InvalidStage)
        );
        assert_eq!(
            m.refund(RefundBy::Game, Build::Same, T + 61),
            Err(LifecycleError::InvalidStage)
        );
    }

    #[test]
    fn the_game_extends_the_deadline_up_to_the_absolute_one() {
        let mut m = joined(false, FIVE);
        let now = T + 60;
        assert_eq!(
            m.extend_deadline(m.deadline - 1, now),
            Err(LifecycleError::InvalidDeadline)
        );
        assert_eq!(
            m.extend_deadline(m.deadline_abs + 1, now),
            Err(LifecycleError::InvalidDeadline)
        );
        m.extend_deadline(now + 24 * 3_600, now).unwrap();
        assert_eq!(m.deadline, now + 24 * 3_600);
        assert_eq!(
            m.extend_deadline(m.deadline + 1, m.deadline),
            Err(LifecycleError::Expired)
        );
    }

    #[test]
    fn only_refunds_of_unplayed_matches_release_the_entry_limit() {
        assert!(RunKind::ByGame.releases_entry());
        assert!(RunKind::Cancelled.releases_entry());
        assert!(RunKind::Abandoned.releases_entry());
        assert!(RunKind::GameUpgraded.releases_entry());
        assert!(!RunKind::Draw.releases_entry());
        assert!(!RunKind::NoShow.releases_entry());
        assert!(!RunKind::Win { winner: 0 }.releases_entry());
    }

    #[test]
    fn the_stored_size_holds_the_largest_record() {
        let mut m = joined(false, FIVE);
        m.settle(Outcome::Winner(0), Build::Same, T + 60).unwrap();
        let bytes = borsh::to_vec(&m).unwrap();
        assert!(bytes.len() <= MatchRecord::SPACE, "{}", bytes.len());
    }
}
