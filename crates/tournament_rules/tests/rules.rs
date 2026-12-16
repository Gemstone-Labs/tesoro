use tournament_rules::{public_win_txp, railcar::railcar_txp};

#[test]
fn ten_seats_with_three_off_share_500_txp_300_125_75() {
    assert_eq!(railcar_txp(10, 1, 3).unwrap(), vec![300, 125, 75]);
}

#[test]
fn five_seats_give_the_odd_leftover_txp_to_the_last_off() {
    assert_eq!(railcar_txp(5, 1, 3).unwrap(), vec![151, 62, 37]);
}

#[test]
fn two_off_split_70_30_and_one_off_takes_all() {
    assert_eq!(railcar_txp(10, 1, 2).unwrap(), vec![350, 150]);
    assert_eq!(railcar_txp(7, 1, 1).unwrap(), vec![350]);
}

#[test]
fn a_ride_nobody_jumped_hands_out_no_txp() {
    assert!(railcar_txp(10, 1, 0).unwrap().is_empty());
}

#[test]
fn a_hundred_seat_car_shares_5000_txp() {
    assert_eq!(railcar_txp(100, 1, 3).unwrap(), vec![3_000, 1_250, 750]);
}

#[test]
fn a_public_win_earns_100_500_or_1000_txp_on_the_1_5_10_ladder() {
    assert_eq!(
        [1, 5, 10].map(public_win_txp),
        [Some(100), Some(500), Some(1_000)]
    );
}

#[test]
fn txp_that_would_not_fit_in_a_u64_is_refused_not_wrapped() {
    assert_eq!(public_win_txp(u64::MAX / 99), None);
    assert_eq!(railcar_txp(100, u64::MAX / 100, 3), None);
}
