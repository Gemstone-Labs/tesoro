//! Many-seat Matches (ADR 0015, paid entry ticket 04): a public car of 2 to 100 seats. Pure Rust:
//! no accounts, no clock. The instruction layer (`instructions::many_seat`) supplies both.
//!
//! * **Open.** The Game opens an empty car at a ladder entry with its seat bounds.
//! * **Boarding.** Players take seats until `max_seats`; each entry leaves the Player's Account at
//!   once. `min_since` is when the seat count last reached `min_seats` (0 while below) and
//!   `first_min_at` when it first did (never cleared), so a Game can run its countdown from either.
//!   A Player may step off any time before departure and gets the entry back at once.
//! * **Departure.** The Game ends boarding with at least `min_seats` seated. The seats aboard then
//!   are the ride: `aboard` fixes the TXP budget and the Tournament current then is stored.
//! * **Result.** The Game sends one of two shapes: `Placed` (the last one to three off, last off
//!   first: every entry aboard is burned and they share 50 TXP per Gema aboard,
//!   `tournament_rules::railcar`) or `Refund` (every entry back, no TXP).
//! * **Settle before refund.** The Game's result is accepted until `refund_after` (24 h after
//!   departure); anyone may refund from then, a Boarding car from `boarding_ends`, any car at once
//!   when the Game's build is proven changed. A refund pays the seats page by page (`owed` counts down).
//!
//! Seats live in pages of [`SEATS_PER_PAGE`] (`state::SeatPage`); a seat's index is
//! `page * SEATS_PER_PAGE + slot` and never changes while the seat is taken.

use super::lifecycle::{MatchId, RunKind, MAX_MATCH_LIFETIME_SECS};
use super::{is_ladder_entry, Build, Key, GEMA, MATCH_TIMEOUT_SECS};

/// Most seats a many-seat Match has.
pub const MAX_SEATS: u8 = 100;
/// Fewest seats a many-seat Match departs with.
pub const MIN_SEATS: u8 = 2;
pub const SEATS_PER_PAGE: usize = PER_PAGE as usize;
const PER_PAGE: u8 = 10;
/// Most places a result names: the last three off.
pub const MAX_PLACES: usize = 3;
/// Seats and departure stop this long before the absolute deadline.
pub const BOARDING_MARGIN_SECS: i64 = MATCH_TIMEOUT_SECS;
/// Anyone may refund a car this long after it left, unless the Game settled it first.
pub const REFUND_AFTER_SECS: i64 = 24 * 60 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeatError {
    BadSeatBounds,
    BadEntry,
    NotBoarding,
    BoardingOver,
    Full,
    BelowMinimum,
    NotGame,
    GameUpgraded,
    /// The Game's deploy slot moved and its build is not recorded yet.
    BuildNotRecorded,
    /// `Placed` names no seat, more than three, a seat twice or a seat past the car.
    BadResult,
    /// The car has not left, or its result is in.
    NotDeparted,
    /// Past `refund_after`: only a refund can happen.
    Expired,
    /// Nobody but the Game may refund the car yet.
    NotExpired,
    /// The car is not paying refunds.
    NotRefunding,
    Math,
}

pub type SeatResult<T> = Result<T, SeatError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManyStage {
    Boarding,
    /// The Game ended boarding: the seats are the ride.
    Departed,
    /// Every entry is going back, page by page.
    Refunding,
    /// Nothing is owed any more.
    Closed,
}

/// Who asks for a car's refund.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CarRefundBy {
    Game,
    Anyone,
}

const BOARDING: u8 = 0;
const DEPARTED: u8 = 1;
const REFUNDING: u8 = 2;
const CLOSED: u8 = 3;

/// The many-seat Match record (`state::ManySeatMatch`), read and written in place by core and
/// read in place by the Game. Byte arrays only (alignment 1, no padding).
#[anchor_lang::zero_copy]
#[derive(Debug, PartialEq, Eq)]
pub struct ManySeatRecord {
    /// The id: the opener's Account and its `next_match` (little endian).
    pub opener: [u8; 32],
    pub n: [u8; 8],
    pub game: [u8; 32],
    /// The Game's settle authority when the car opened: only it departs and settles.
    pub settle_authority: [u8; 32],
    deploy_slot: [u8; 8],
    entry: [u8; 8],
    opened_at: [u8; 8],
    deadline_abs: [u8; 8],
    min_since: [u8; 8],
    /// When `seated` first reached `min_seats`; never cleared (a Game's fixed departure time).
    first_min_at: [u8; 8],
    departed_at: [u8; 8],
    /// From departure: anyone may refund the car from this time on.
    refund_after: [u8; 8],
    /// The Tournament current at departure (0 before).
    tournament: [u8; 8],
    pub asset: u8,
    pub min_seats: u8,
    pub max_seats: u8,
    /// Seats taken right now.
    pub seated: u8,
    /// Seats aboard at departure: the TXP budget's base.
    pub aboard: u8,
    /// Seat pages created so far (always in order, page `pages` is the next one).
    pub pages: u8,
    stage: u8,
    /// How the car ended (`RunKind` code), once its result or refund is in.
    kind: u8,
    /// While Refunding: seats still to be paid back.
    pub owed: u8,
    pub reserved: [u8; 7],
}

impl ManySeatRecord {
    pub const LEN: usize = 32 * 3 + 8 * 10 + 9 + 7;

    /// Opens an empty car for `entry` (a ladder size) with its seat bounds.
    pub fn open(
        id: MatchId,
        (game, settle_authority, deploy_slot): (Key, Key, u64),
        entry: u64,
        asset: u8,
        (min_seats, max_seats): (u8, u8),
        now: i64,
    ) -> SeatResult<Self> {
        if !(MIN_SEATS..=MAX_SEATS).contains(&min_seats)
            || !(min_seats..=MAX_SEATS).contains(&max_seats)
        {
            return Err(SeatError::BadSeatBounds);
        }
        if !is_ladder_entry(entry) {
            return Err(SeatError::BadEntry);
        }
        let deadline_abs = now
            .checked_add(MAX_MATCH_LIFETIME_SECS)
            .ok_or(SeatError::Math)?;
        Ok(Self {
            opener: id.opener,
            n: id.n.to_le_bytes(),
            game,
            settle_authority,
            deploy_slot: deploy_slot.to_le_bytes(),
            entry: entry.to_le_bytes(),
            opened_at: now.to_le_bytes(),
            deadline_abs: deadline_abs.to_le_bytes(),
            min_since: [0; 8],
            first_min_at: [0; 8],
            departed_at: [0; 8],
            refund_after: [0; 8],
            tournament: [0; 8],
            asset,
            min_seats,
            max_seats,
            seated: 0,
            aboard: 0,
            pages: 0,
            stage: BOARDING,
            kind: 0,
            owed: 0,
            reserved: [0; 7],
        })
    }

    pub fn id(&self) -> MatchId {
        MatchId {
            opener: self.opener,
            n: u64::from_le_bytes(self.n),
        }
    }
    pub fn deploy_slot(&self) -> u64 {
        u64::from_le_bytes(self.deploy_slot)
    }
    /// Each seat's entry, in Gema base units.
    pub fn entry(&self) -> u64 {
        u64::from_le_bytes(self.entry)
    }
    pub fn opened_at(&self) -> i64 {
        i64::from_le_bytes(self.opened_at)
    }
    /// Nothing happens to the car past this but a refund; fixed at open.
    pub fn deadline_abs(&self) -> i64 {
        i64::from_le_bytes(self.deadline_abs)
    }
    /// When `seated` last reached `min_seats`; 0 while below it.
    pub fn min_since(&self) -> i64 {
        i64::from_le_bytes(self.min_since)
    }
    /// When `seated` first reached `min_seats`, 0 until then; a step-off never clears it.
    pub fn first_min_at(&self) -> i64 {
        i64::from_le_bytes(self.first_min_at)
    }
    pub fn departed_at(&self) -> i64 {
        i64::from_le_bytes(self.departed_at)
    }
    /// Anyone may refund the car from this time on (0 before departure).
    pub fn refund_after(&self) -> i64 {
        i64::from_le_bytes(self.refund_after)
    }
    /// The Tournament current at departure (0 before departure).
    pub fn tournament(&self) -> u64 {
        u64::from_le_bytes(self.tournament)
    }
    /// Seats and departure are refused from this time on.
    pub fn boarding_ends(&self) -> i64 {
        self.deadline_abs().saturating_sub(BOARDING_MARGIN_SECS)
    }

    pub fn stage(&self) -> ManyStage {
        match self.stage {
            BOARDING => ManyStage::Boarding,
            DEPARTED => ManyStage::Departed,
            REFUNDING => ManyStage::Refunding,
            _ => ManyStage::Closed,
        }
    }

    /// How the car ended, once its result or refund is in.
    pub fn kind(&self) -> Option<RunKind> {
        (self.stage == REFUNDING || self.stage == CLOSED)
            .then(|| RunKind::from_code(self.kind))
            .flatten()
    }

    /// Usable slots of page `page`: a car of 25 seats has pages of 10, 10 and 5.
    pub fn page_slots(&self, page: u8) -> usize {
        let start = usize::from(page).saturating_mul(SEATS_PER_PAGE);
        usize::from(self.max_seats)
            .saturating_sub(start)
            .min(SEATS_PER_PAGE)
    }

    fn boarding(&self) -> SeatResult<()> {
        if self.stage != BOARDING {
            return Err(SeatError::NotBoarding);
        }
        Ok(())
    }

    /// Counts one more seat.
    pub fn take_seat(&mut self, now: i64) -> SeatResult<()> {
        self.boarding()?;
        if now >= self.boarding_ends() {
            return Err(SeatError::BoardingOver);
        }
        if self.seated >= self.max_seats {
            return Err(SeatError::Full);
        }
        self.seated = self.seated.checked_add(1).ok_or(SeatError::Math)?;
        if self.seated == self.min_seats {
            self.min_since = now.to_le_bytes();
            if self.first_min_at == [0; 8] {
                self.first_min_at = self.min_since;
            }
        }
        Ok(())
    }

    /// Counts one seat fewer (a step-off before departure).
    pub fn leave_seat(&mut self) -> SeatResult<()> {
        self.boarding()?;
        self.seated = self.seated.checked_sub(1).ok_or(SeatError::Math)?;
        if self.seated < self.min_seats {
            self.min_since = [0; 8];
        }
        Ok(())
    }

    /// The Game ends boarding, on the build the car opened under, with at least `min_seats`
    /// seated. `tournament` is the Tournament current now: the ride's TXP counts there.
    pub fn depart(
        &mut self,
        now: i64,
        authority: &Key,
        build: Build,
        tournament: u64,
    ) -> SeatResult<()> {
        self.boarding()?;
        if *authority != self.settle_authority {
            return Err(SeatError::NotGame);
        }
        on_same_build(build)?;
        if now >= self.boarding_ends() {
            return Err(SeatError::BoardingOver);
        }
        if self.seated < self.min_seats {
            return Err(SeatError::BelowMinimum);
        }
        let after = now
            .checked_add(REFUND_AFTER_SECS)
            .ok_or(SeatError::Math)?
            .min(self.deadline_abs());
        self.stage = DEPARTED;
        self.aboard = self.seated;
        self.departed_at = now.to_le_bytes();
        self.refund_after = after.to_le_bytes();
        self.tournament = tournament.to_le_bytes();
        Ok(())
    }

    /// The Game's `Placed` result: `seats` are the last one to three off, last off first, by core
    /// seat index. Every entry aboard is burned; returns each place's TXP (50 TXP per Gema aboard,
    /// 60/25/15, 70/30 or all, each rounded down, the leftover to the last off). Accepted once,
    /// while Departed, before `refund_after`, on the build the car opened under. The caller checks
    /// that each seat is taken.
    pub fn place(&mut self, seats: &[u8], build: Build, now: i64) -> SeatResult<Vec<u64>> {
        self.settling(build, now)?;
        let distinct = seats
            .iter()
            .enumerate()
            .all(|(i, s)| seats.iter().take(i).all(|earlier| earlier != s));
        if seats.is_empty()
            || seats.len() > MAX_PLACES
            || !distinct
            || seats.iter().any(|s| *s >= self.max_seats)
        {
            return Err(SeatError::BadResult);
        }
        let txp = tournament_rules::railcar::railcar_txp(
            u32::from(self.aboard),
            self.entry() / GEMA,
            u32::try_from(seats.len()).map_err(|_| SeatError::BadResult)?,
        )
        .ok_or(SeatError::Math)?;
        self.stage = CLOSED;
        self.kind = RunKind::Placed.code();
        Ok(txp)
    }

    /// A refund of every seat. The Game may refund before its result; anyone may refund a Boarding
    /// car from `boarding_ends`, a Departed one from `refund_after`, and any car at once when the
    /// Game's build changed. Returns how the car ended; it then pays `owed` seats back (none: it is
    /// Closed already).
    pub fn refund(&mut self, by: CarRefundBy, build: Build, now: i64) -> SeatResult<RunKind> {
        let due = match self.stage {
            BOARDING => self.boarding_ends(),
            DEPARTED => self.refund_after(),
            _ => return Err(SeatError::NotDeparted),
        };
        let kind = match by {
            CarRefundBy::Game => RunKind::ByGame,
            CarRefundBy::Anyone if build == Build::Changed => RunKind::GameUpgraded,
            CarRefundBy::Anyone if now >= due => RunKind::Abandoned,
            CarRefundBy::Anyone => return Err(SeatError::NotExpired),
        };
        self.kind = kind.code();
        self.owed = self.seated;
        self.stage = if self.owed == 0 { CLOSED } else { REFUNDING };
        Ok(kind)
    }

    /// One seat of a refunding car has its entry back; the car closes with the last one.
    pub fn seat_refunded(&mut self) -> SeatResult<()> {
        if self.stage != REFUNDING {
            return Err(SeatError::NotRefunding);
        }
        self.owed = self.owed.checked_sub(1).ok_or(SeatError::Math)?;
        if self.owed == 0 {
            self.stage = CLOSED;
        }
        Ok(())
    }

    fn settling(&self, build: Build, now: i64) -> SeatResult<()> {
        if self.stage != DEPARTED {
            return Err(SeatError::NotDeparted);
        }
        on_same_build(build)?;
        if now >= self.refund_after() {
            return Err(SeatError::Expired);
        }
        Ok(())
    }

    /// The Game's `Refund` result: the same window as `place`.
    pub fn refund_by_result(&mut self, build: Build, now: i64) -> SeatResult<RunKind> {
        self.settling(build, now)?;
        self.refund(CarRefundBy::Game, build, now)
    }
}

/// A step only the build the car opened under may take.
fn on_same_build(build: Build) -> SeatResult<()> {
    match build {
        Build::Same => Ok(()),
        Build::Changed => Err(SeatError::GameUpgraded),
        Build::NotRecorded => Err(SeatError::BuildNotRecorded),
    }
}

/// Index of a seat in its Match.
pub fn seat_index(page: u8, slot: usize) -> Option<u8> {
    usize::from(page)
        .checked_mul(SEATS_PER_PAGE)?
        .checked_add(slot)
        .and_then(|i| u8::try_from(i).ok())
}

/// The page seat `seat` lives on.
pub const fn page_of(seat: u8) -> u8 {
    seat / PER_PAGE
}

/// Seat `seat`'s slot in its page.
pub const fn slot_of(seat: u8) -> usize {
    (seat % PER_PAGE) as usize
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeatState {
    Empty,
    Seated,
    /// A refunded car paid this seat back.
    Refunded,
}

const SEAT_EMPTY: u8 = 0;
const SEAT_SEATED: u8 = 1;
const SEAT_REFUNDED: u8 = 2;

/// One seat of a page. Byte arrays only (alignment 1, no padding), so a page is read in place.
#[anchor_lang::zero_copy]
#[derive(Debug, PartialEq, Eq)]
pub struct Seat {
    state: u8,
    pub reserved: [u8; 7],
    /// The start of the Entry Limit period the entry counted in (0: not counted).
    limit_from: [u8; 8],
    /// The Player's core Account.
    player: [u8; 32],
    /// The seat key that plays the seat (the Player's wallet when it named none).
    signer: [u8; 32],
}

impl Seat {
    pub const LEN: usize = 80;

    pub fn state(&self) -> SeatState {
        match self.state {
            SEAT_SEATED => SeatState::Seated,
            SEAT_REFUNDED => SeatState::Refunded,
            _ => SeatState::Empty,
        }
    }

    pub fn fill(&mut self, player: Key, signer: Key, limit_from: i64) {
        self.state = SEAT_SEATED;
        self.reserved = [0; 7];
        self.limit_from = limit_from.to_le_bytes();
        self.player = player;
        self.signer = signer;
    }

    pub fn clear(&mut self) {
        self.state = SEAT_EMPTY;
        self.reserved = [0; 7];
        self.limit_from = [0; 8];
        self.player = [0; 32];
        self.signer = [0; 32];
    }

    pub fn mark_refunded(&mut self) {
        self.state = SEAT_REFUNDED;
    }

    pub fn player(&self) -> Key {
        self.player
    }
    pub fn signer(&self) -> Key {
        self.signer
    }
    pub fn limit_from(&self) -> i64 {
        i64::from_le_bytes(self.limit_from)
    }
}

#[cfg(test)]
mod tests;
