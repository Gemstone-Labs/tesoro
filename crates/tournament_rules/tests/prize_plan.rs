use tournament_rules::plan::{frozen_prize_money, prize_plan, PlanError, Prize, PrizeRules, USDO};

const TXP: u64 = 10_000_000;

fn launch_rules() -> PrizeRules {
    PrizeRules {
        grand_bps: 2_500,
        big_count: 10,
        big_bps: 250,
        small_bps: 5_000,
        small_prize: 100 * USDO,
        max_small: 4_096,
    }
}

#[test]
fn the_worked_example_pool_of_170000_pays_42500_ten_of_4250_and_850_of_100() {
    let plan = prize_plan(170_000 * USDO, TXP, &launch_rules()).unwrap();
    assert_eq!(plan.grand, 42_500 * USDO);
    assert_eq!(plan.big_each, 4_250 * USDO);
    assert_eq!(plan.big_count, 10);
    assert_eq!(plan.small_count, 850);
    assert_eq!(plan.remainder, 0);
}

#[test]
fn when_the_small_prize_limit_binds_each_small_prize_grows_instead_of_rolling_over() {
    let rules = PrizeRules {
        max_small: 1_000,
        ..launch_rules()
    };
    // 50% of 300,000 = 150,000 would be 1,500 prizes of 100: the 1,000 allowed get 150 each.
    let plan = prize_plan(300_000 * USDO, TXP, &rules).unwrap();
    assert_eq!(plan.small_count, 1_000);
    assert_eq!(plan.small_prize, 150 * USDO);
    assert_eq!(plan.remainder, 0);
}

#[test]
fn a_grown_small_prize_is_rounded_down_to_whole_usdo_and_the_cents_roll_over() {
    let rules = PrizeRules {
        max_small: 1_000,
        ..launch_rules()
    };
    // 150,000.5 USDO / 1,000 = 150.0005: each pays 150, the 0.5 rolls over.
    let plan = prize_plan(300_001 * USDO, TXP, &rules).unwrap();
    assert_eq!(plan.small_prize, 150 * USDO);
    assert_eq!(plan.grand, 75_000_250_000);
    assert_eq!(plan.big_each, 7_500_025_000);
    assert_eq!(plan.remainder, 500_000);
}

#[test]
fn a_small_prize_limit_of_zero_pays_no_small_prize() {
    let rules = PrizeRules {
        max_small: 0,
        ..launch_rules()
    };
    let plan = prize_plan(300_000 * USDO, TXP, &rules).unwrap();
    assert_eq!((plan.small_count, plan.small_prize), (0, 100 * USDO));
    assert_eq!(plan.remainder, 150_000 * USDO);
}

#[test]
fn a_pool_of_199_99_pays_no_small_prize_and_rolls_the_small_share_over() {
    let plan = prize_plan(199_990_000, TXP, &launch_rules()).unwrap();
    assert_eq!(plan.grand, 49_997_500);
    assert_eq!(plan.big_each, 4_999_750);
    assert_eq!(plan.small_count, 0);
    assert_eq!(plan.remainder, 99_995_000);
}

#[test]
fn rules_whose_shares_are_not_exactly_100_percent_are_refused() {
    let rules = PrizeRules {
        small_bps: 4_999,
        ..launch_rules()
    };
    assert_eq!(rules.validate(), Err(PlanError::SharesNot100Percent));
    assert_eq!(
        prize_plan(1_000 * USDO, TXP, &rules),
        Err(PlanError::SharesNot100Percent)
    );
}

#[test]
fn more_than_ten_big_prizes_are_refused() {
    let rules = PrizeRules {
        big_count: 11,
        big_bps: 227,
        small_bps: 5_003,
        ..launch_rules()
    };
    assert_eq!(rules.validate(), Err(PlanError::TooManyBigPrizes));
}

#[test]
fn a_small_prize_under_one_usdo_or_a_cap_over_4096_is_refused() {
    assert_eq!(
        PrizeRules {
            small_prize: USDO - 1,
            ..launch_rules()
        }
        .validate(),
        Err(PlanError::SmallPrizeTooSmall)
    );
    assert_eq!(
        PrizeRules {
            max_small: 4_097,
            ..launch_rules()
        }
        .validate(),
        Err(PlanError::TooManySmallPrizes)
    );
}

#[test]
fn the_launch_rules_are_valid() {
    assert_eq!(launch_rules().validate(), Ok(()));
}

#[test]
fn a_tournament_with_no_txp_rolls_its_whole_pool_over_and_promises_no_prize() {
    let plan = prize_plan(170_000 * USDO, 0, &launch_rules()).unwrap();
    assert_eq!((plan.grand, plan.big_count, plan.small_count), (0, 0, 0));
    assert_eq!(plan.remainder, 170_000 * USDO);
}

#[test]
fn prizes_are_numbered_grand_0_then_big_1_to_10_then_small_from_11() {
    let plan = prize_plan(170_000 * USDO, TXP, &launch_rules()).unwrap();
    assert_eq!(plan.number(Prize::Grand), Some(0));
    assert_eq!(plan.number(Prize::Big(0)), Some(1));
    assert_eq!(plan.number(Prize::Big(9)), Some(10));
    assert_eq!(plan.number(Prize::Small(0)), Some(11));
    assert_eq!(plan.number(Prize::Small(849)), Some(860));
}

#[test]
fn a_prize_the_plan_does_not_promise_has_no_number() {
    let plan = prize_plan(170_000 * USDO, TXP, &launch_rules()).unwrap();
    assert_eq!(plan.number(Prize::Big(10)), None);
    assert_eq!(plan.number(Prize::Small(850)), None);
    let empty = prize_plan(170_000 * USDO, 0, &launch_rules()).unwrap();
    assert_eq!(empty.number(Prize::Grand), None);
}

/// The Payout cap in USDO base units per TXP at launch: 95 cents per Gema played.
const CAP: u64 = 19_000;

#[test]
fn the_payout_cap_binds_when_the_pool_and_rollover_exceed_it() {
    // 10,000,000 TXP x 0.019 = 190,000 USDO: a 200,000 Pool + 30,000 Rollover pays 190,000.
    assert_eq!(
        frozen_prize_money(200_000 * USDO, 30_000 * USDO, TXP, CAP),
        190_000 * USDO
    );
}

#[test]
fn under_the_payout_cap_the_whole_pool_and_rollover_are_frozen() {
    assert_eq!(
        frozen_prize_money(150_000 * USDO, 20_000 * USDO, TXP, CAP),
        170_000 * USDO
    );
}

#[test]
fn a_tournament_with_no_txp_freezes_nothing() {
    assert_eq!(frozen_prize_money(150_000 * USDO, 20_000 * USDO, 0, CAP), 0);
}

#[test]
fn the_frozen_amount_never_overflows() {
    assert_eq!(
        frozen_prize_money(u64::MAX, u64::MAX, u64::MAX, 20_000),
        u64::MAX
    );
}
