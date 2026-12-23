use super::*;
use crate::ledger::RAILCAR_ENTRY;

const T: i64 = 1_800_000_000;
const OPENER: Key = [1; 32];
const GAME: Key = [9; 32];
const AUTH: Key = [8; 32];

fn car(min: u8, max: u8) -> ManySeatRecord {
    ManySeatRecord::open(
        MatchId {
            opener: OPENER,
            n: 4,
        },
        (GAME, AUTH, 100),
        RAILCAR_ENTRY,
        0,
        (min, max),
        T,
    )
    .unwrap()
}

/// A car of `seats` that left at `T + 60`, in Tournament 3.
fn departed(seats: u8) -> ManySeatRecord {
    let mut c = car(MIN_SEATS.min(seats), MAX_SEATS);
    for _ in 0..seats {
        c.take_seat(T + 1).unwrap();
    }
    c.depart(T + 60, &AUTH, Build::Same, 3).unwrap();
    c
}

#[test]
fn a_car_opens_only_at_a_ladder_entry_with_sane_bounds() {
    for entry in [0, 100, 2 * GEMA] {
        assert_eq!(
            ManySeatRecord::open(
                MatchId {
                    opener: OPENER,
                    n: 0
                },
                (GAME, AUTH, 1),
                entry,
                0,
                (5, 100),
                T
            ),
            Err(SeatError::BadEntry)
        );
    }
    for bounds in [(1, 10), (6, 5), (5, 101)] {
        assert_eq!(
            ManySeatRecord::open(
                MatchId {
                    opener: OPENER,
                    n: 0
                },
                (GAME, AUTH, 1),
                RAILCAR_ENTRY,
                0,
                bounds,
                T
            ),
            Err(SeatError::BadSeatBounds)
        );
    }
    let c = car(5, 100);
    assert_eq!(c.entry(), 1_000_000);
    assert_eq!(c.stage(), ManyStage::Boarding);
    assert_eq!(c.id().n, 4);
}

#[test]
fn boarding_counts_seats_and_remembers_when_the_minimum_was_first_reached() {
    let mut c = car(2, 3);
    c.take_seat(T + 1).unwrap();
    assert_eq!(c.min_since(), 0);
    c.take_seat(T + 2).unwrap();
    assert_eq!((c.min_since(), c.first_min_at()), (T + 2, T + 2));
    c.leave_seat().unwrap();
    assert_eq!((c.min_since(), c.first_min_at()), (0, T + 2));
    c.take_seat(T + 5).unwrap();
    c.take_seat(T + 6).unwrap();
    assert_eq!(c.take_seat(T + 7), Err(SeatError::Full));
    assert_eq!(c.seated, 3);
}

#[test]
fn nobody_boards_after_boarding_ends() {
    let mut c = car(2, 10);
    assert_eq!(c.take_seat(c.boarding_ends()), Err(SeatError::BoardingOver));
}

#[test]
fn only_the_game_departs_a_car_with_its_minimum_on_its_own_build() {
    let mut c = car(5, 100);
    for _ in 0..4 {
        c.take_seat(T + 1).unwrap();
    }
    assert_eq!(
        c.depart(T + 60, &AUTH, Build::Same, 3),
        Err(SeatError::BelowMinimum)
    );
    c.take_seat(T + 2).unwrap();
    assert_eq!(
        c.depart(T + 60, &[7; 32], Build::Same, 3),
        Err(SeatError::NotGame)
    );
    assert_eq!(
        c.depart(T + 60, &AUTH, Build::Changed, 3),
        Err(SeatError::GameUpgraded)
    );
    c.depart(T + 60, &AUTH, Build::Same, 3).unwrap();
    assert_eq!(c.stage(), ManyStage::Departed);
    assert_eq!((c.aboard, c.tournament()), (5, 3));
    assert_eq!(c.refund_after(), T + 60 + REFUND_AFTER_SECS);
    assert_eq!(c.take_seat(T + 61), Err(SeatError::NotBoarding));
    assert_eq!(c.leave_seat(), Err(SeatError::NotBoarding));
}

#[test]
fn the_budget_counts_only_seats_aboard_at_departure() {
    // Six boarded, one stepped off: five aboard, 250 TXP to share.
    let mut c = car(5, 100);
    for _ in 0..6 {
        c.take_seat(T + 1).unwrap();
    }
    c.leave_seat().unwrap();
    c.depart(T + 60, &AUTH, Build::Same, 3).unwrap();
    let txp = c.place(&[4, 1, 0], Build::Same, T + 120).unwrap();
    assert_eq!(txp, vec![151, 62, 37]);
    assert_eq!(txp.iter().sum::<u64>(), 250);
}

#[test]
fn shares_match_the_ticket_vectors() {
    // 5 riders 151/62/37, 10 riders 300/125/75 (ticket 04, from the 01 vectors).
    assert_eq!(
        departed(5).place(&[0, 1, 2], Build::Same, T + 120).unwrap(),
        vec![151, 62, 37]
    );
    assert_eq!(
        departed(10)
            .place(&[9, 8, 7], Build::Same, T + 120)
            .unwrap(),
        vec![300, 125, 75]
    );
}

#[test]
fn one_two_and_three_jumpers_split_100_70_30_and_60_25_15() {
    assert_eq!(
        departed(5).place(&[3], Build::Same, T + 120).unwrap(),
        vec![250]
    );
    assert_eq!(
        departed(5).place(&[3, 1], Build::Same, T + 120).unwrap(),
        vec![175, 75]
    );
    // 100 seats: 5,000 TXP.
    assert_eq!(
        departed(100)
            .place(&[99, 50, 0], Build::Same, T + 120)
            .unwrap(),
        vec![3_000, 1_250, 750]
    );
}

#[test]
fn an_odd_car_never_hands_out_more_than_50_txp_per_gema_aboard() {
    // 7 aboard: 350 TXP; 60/25/15 = 210/87.5/52.5 rounded down, 1 left over to the last off.
    let txp = departed(7).place(&[6, 5, 4], Build::Same, T + 120).unwrap();
    assert_eq!(txp, vec![211, 87, 52]);
    assert_eq!(txp.iter().sum::<u64>(), 350);
}

#[test]
fn a_placed_result_names_one_to_three_distinct_seats_of_the_car() {
    for bad in [&[][..], &[1, 2, 3, 4][..], &[1, 1][..], &[100][..]] {
        assert_eq!(
            departed(5).place(bad, Build::Same, T + 120),
            Err(SeatError::BadResult)
        );
    }
}

#[test]
fn a_result_is_accepted_once_and_closes_the_car() {
    let mut c = departed(5);
    c.place(&[0], Build::Same, T + 120).unwrap();
    assert_eq!(
        (c.stage(), c.kind()),
        (ManyStage::Closed, Some(RunKind::Placed))
    );
    assert_eq!(
        c.place(&[0], Build::Same, T + 121),
        Err(SeatError::NotDeparted)
    );
    assert_eq!(
        c.refund_by_result(Build::Same, T + 121),
        Err(SeatError::NotDeparted)
    );
    assert_eq!(
        c.refund(CarRefundBy::Anyone, Build::Same, c.refund_after()),
        Err(SeatError::NotDeparted)
    );
}

#[test]
fn a_build_nobody_recorded_stops_departure_and_results_but_gives_no_early_refund() {
    let mut c = car(2, 100);
    c.take_seat(T + 1).unwrap();
    c.take_seat(T + 2).unwrap();
    assert_eq!(
        c.depart(T + 60, &AUTH, Build::NotRecorded, 3),
        Err(SeatError::BuildNotRecorded)
    );
    assert_eq!(
        c.refund(CarRefundBy::Anyone, Build::NotRecorded, T + 61),
        Err(SeatError::NotExpired)
    );
    let mut c = departed(5);
    assert_eq!(
        c.place(&[0], Build::NotRecorded, T + 120),
        Err(SeatError::BuildNotRecorded)
    );
    assert_eq!(
        c.refund_by_result(Build::NotRecorded, T + 120),
        Err(SeatError::BuildNotRecorded)
    );
    assert_eq!(
        c.refund(CarRefundBy::Anyone, Build::NotRecorded, T + 120),
        Err(SeatError::NotExpired)
    );
    // the Game's plain refund and the outsider's at the refund time never depended on the build
    let due = c.refund_after();
    assert_eq!(
        c.refund(CarRefundBy::Anyone, Build::NotRecorded, due),
        Ok(RunKind::Abandoned)
    );
    assert_eq!(
        departed(5).refund(CarRefundBy::Game, Build::NotRecorded, T + 120),
        Ok(RunKind::ByGame)
    );
}

#[test]
fn no_result_before_departure_or_on_a_changed_build() {
    let mut c = car(5, 100);
    assert_eq!(
        c.place(&[0], Build::Same, T + 1),
        Err(SeatError::NotDeparted)
    );
    let mut c = departed(5);
    assert_eq!(
        c.place(&[0], Build::Changed, T + 120),
        Err(SeatError::GameUpgraded)
    );
}

#[test]
fn nobody_jumped_refunds_every_seat_page_by_page() {
    let mut c = departed(5);
    assert_eq!(
        c.refund_by_result(Build::Same, T + 120),
        Ok(RunKind::ByGame)
    );
    assert_eq!((c.stage(), c.owed), (ManyStage::Refunding, 5));
    for _ in 0..4 {
        c.seat_refunded().unwrap();
    }
    assert_eq!(c.stage(), ManyStage::Refunding);
    c.seat_refunded().unwrap();
    assert_eq!(
        (c.stage(), c.kind()),
        (ManyStage::Closed, Some(RunKind::ByGame))
    );
    assert_eq!(c.seat_refunded(), Err(SeatError::NotRefunding));
}

#[test]
fn the_games_result_beats_an_outsiders_refund_until_refund_after() {
    let c = departed(5);
    let due = c.refund_after();
    let mut early = c;
    assert_eq!(
        early.refund(CarRefundBy::Anyone, Build::Same, due - 1),
        Err(SeatError::NotExpired)
    );
    assert!(early.place(&[0], Build::Same, due - 1).is_ok());

    let mut late = c;
    assert_eq!(late.place(&[0], Build::Same, due), Err(SeatError::Expired));
    assert_eq!(
        late.refund_by_result(Build::Same, due),
        Err(SeatError::Expired)
    );
    assert_eq!(
        late.refund(CarRefundBy::Anyone, Build::Same, due),
        Ok(RunKind::Abandoned)
    );
}

#[test]
fn a_boarding_car_is_refunded_by_anyone_only_once_boarding_ended_or_the_build_changed() {
    let mut c = car(5, 100);
    c.take_seat(T + 1).unwrap();
    assert_eq!(
        c.refund(CarRefundBy::Anyone, Build::Same, T + 2),
        Err(SeatError::NotExpired)
    );
    assert_eq!(
        c.refund(CarRefundBy::Anyone, Build::Changed, T + 2),
        Ok(RunKind::GameUpgraded)
    );
    assert_eq!(c.owed, 1);

    let mut c = car(5, 100);
    c.take_seat(T + 1).unwrap();
    let ends = c.boarding_ends();
    assert_eq!(
        c.refund(CarRefundBy::Anyone, Build::Same, ends),
        Ok(RunKind::Abandoned)
    );
}

#[test]
fn an_empty_car_closes_at_once_when_refunded() {
    let mut c = car(5, 100);
    assert_eq!(
        c.refund(CarRefundBy::Game, Build::Same, T + 1),
        Ok(RunKind::ByGame)
    );
    assert_eq!((c.stage(), c.owed), (ManyStage::Closed, 0));
}

#[test]
fn every_car_refund_gives_the_entries_back_to_the_entry_limit_and_a_placed_ride_does_not() {
    assert!(RunKind::ByGame.releases_entry());
    assert!(RunKind::Abandoned.releases_entry());
    assert!(RunKind::GameUpgraded.releases_entry());
    assert!(!RunKind::Placed.releases_entry());
}

#[test]
fn a_car_kind_reads_back_from_its_stored_code() {
    for k in [
        RunKind::Cancelled,
        RunKind::Abandoned,
        RunKind::GameUpgraded,
        RunKind::ByGame,
        RunKind::Placed,
    ] {
        assert_eq!(RunKind::from_code(k.code()), Some(k));
    }
    assert_eq!(
        RunKind::from_code(0),
        None,
        "a win's code carries no winner"
    );
}

#[test]
fn pages_hold_ten_seats_and_the_last_one_the_rest() {
    let c = car(5, 25);
    assert_eq!(
        (c.page_slots(0), c.page_slots(2), c.page_slots(3)),
        (10, 5, 0)
    );
    assert_eq!(seat_index(2, 4), Some(24));
    assert_eq!(seat_index(25, 6), None, "past a u8");
}

#[test]
fn a_seat_remembers_its_player_key_and_entry_limit_period() {
    let mut s: Seat = bytemuck::Zeroable::zeroed();
    assert_eq!(s.state(), SeatState::Empty);
    s.fill([3; 32], [4; 32], 77);
    assert_eq!(
        (s.state(), s.player(), s.signer(), s.limit_from()),
        (SeatState::Seated, [3; 32], [4; 32], 77)
    );
    s.mark_refunded();
    assert_eq!(s.state(), SeatState::Refunded);
    s.clear();
    assert_eq!((s.state(), s.player()), (SeatState::Empty, [0; 32]));
}

#[test]
fn the_stored_sizes_match_the_layouts() {
    assert_eq!(std::mem::size_of::<ManySeatRecord>(), ManySeatRecord::LEN);
    assert_eq!(std::mem::size_of::<Seat>(), Seat::LEN);
}
