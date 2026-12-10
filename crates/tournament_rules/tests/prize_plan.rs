use tournament_rules::plan::{prize_plan, PlanError, PrizeRules, USDO};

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
    let plan = prize_plan(170_000 * USDO, &launch_rules()).unwrap();
    assert_eq!(plan.grand, 42_500 * USDO);
    assert_eq!(plan.big_each, 4_250 * USDO);
    assert_eq!(plan.big_count, 10);
    assert_eq!(plan.small_count, 850);
    assert_eq!(plan.remainder, 0);
}

#[test]
fn small_prizes_stop_at_the_cap_and_the_rest_rolls_over() {
    let rules = PrizeRules {
        max_small: 1_000,
        ..launch_rules()
    };
    // 50% of 300,000 = 150,000 would be 1,500 prizes of 100; only 1,000 are paid.
    let plan = prize_plan(300_000 * USDO, &rules).unwrap();
    assert_eq!(plan.small_count, 1_000);
    assert_eq!(plan.remainder, 50_000 * USDO);
}

#[test]
fn a_pool_of_199_99_pays_no_small_prize_and_rolls_the_small_share_over() {
    let plan = prize_plan(199_990_000, &launch_rules()).unwrap();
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
        prize_plan(1_000 * USDO, &rules),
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
