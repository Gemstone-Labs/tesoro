//! Buying Gemas and cashing USDO out: the fee arithmetic and the Config bounds (spec "Buying and
//! cashing out", "Units and accounts").
//!
//! Fees round up (`ceil(amount × bps / 10,000)`), so no amount, however small, is fee-free.

use super::*;
use anchor_lang::prelude::{borsh, AnchorDeserialize, AnchorSerialize};
use tournament_rules::plan::PrizeRules;

/// Highest Purchase Fee the admin may set.
pub const MAX_PURCHASE_FEE_BPS: u16 = 3_000;
/// Highest Cash-out Fee the admin may set.
pub const MAX_CASHOUT_FEE_BPS: u16 = 1_000;
/// Highest Payout cap, in USDO base units per TXP: $1 per Gema played (50 TXP per Gema burned).
pub const MAX_PAYOUT_PER_TXP: u64 = 20_000;
pub const MIN_TOURNAMENT_SECS: i64 = 60 * 60;
pub const MAX_TOURNAMENT_SECS: i64 = 365 * 24 * 60 * 60;
pub const MIN_SEAL_GRACE_SECS: i64 = 60;
pub const MAX_SEAL_GRACE_SECS: i64 = 7 * 24 * 60 * 60;
pub const MAX_REVIEW_SECS: i64 = 30 * 24 * 60 * 60;
pub const MIN_CLAIM_SECS: i64 = 60 * 60;
pub const MAX_CLAIM_SECS: i64 = 180 * 24 * 60 * 60;

/// `ceil(amount × bps / 10,000)`.
pub fn fee_ceil(amount: u64, bps: u16) -> CoreResult<u64> {
    let scaled = u128::from(amount)
        .checked_mul(u128::from(bps))
        .ok_or(CoreError::Math)?;
    let fee = scaled.div_ceil(u128::from(BPS));
    u64::try_from(fee).map_err(|_| CoreError::Math)
}

/// A purchase of `amount` Gemas (base units): the fee Tesoro keeps and what goes into the Pool.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Purchase {
    pub fee: u64,
    pub to_pool: u64,
}

/// Quotes a purchase. `amount` must be a whole number of Gemas, at least one; the fee in force must
/// not be above the `max_fee_bps` the Player signed.
pub fn purchase(amount: u64, fee_bps: u16, max_fee_bps: u16) -> CoreResult<Purchase> {
    if amount < GEMA || !amount.is_multiple_of(GEMA) {
        return Err(CoreError::NotWholeGemas);
    }
    if fee_bps > max_fee_bps {
        return Err(CoreError::FeeAboveMax);
    }
    let fee = fee_ceil(amount, fee_bps)?;
    let to_pool = amount.checked_sub(fee).ok_or(CoreError::Math)?;
    Ok(Purchase { fee, to_pool })
}

/// A cash-out of `amount` USDO: the fee Tesoro keeps and the USDC the Player receives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CashOut {
    pub fee: u64,
    pub received: u64,
}

/// Quotes a cash-out of at least 1 USDO; refused when the Player would receive less than the
/// `min_received` they signed.
pub fn cash_out(amount: u64, fee_bps: u16, min_received: u64) -> CoreResult<CashOut> {
    if amount < USDO {
        return Err(CoreError::BelowMinimum);
    }
    let fee = fee_ceil(amount, fee_bps)?;
    let received = amount.checked_sub(fee).ok_or(CoreError::Math)?;
    if received < min_received {
        return Err(CoreError::ReceivedBelowMin);
    }
    Ok(CashOut { fee, received })
}

/// The prize rules as stored on chain (the shared crate's `PrizeRules`, with Borsh).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub struct PrizeRulesData {
    pub grand_bps: u16,
    pub big_count: u8,
    pub big_bps: u16,
    pub small_bps: u16,
    pub small_prize: u64,
    pub max_small: u32,
}

impl PrizeRulesData {
    pub const SPACE: usize = 2 + 1 + 2 + 2 + 8 + 4;

    pub fn rules(&self) -> PrizeRules {
        PrizeRules {
            grand_bps: self.grand_bps,
            big_count: self.big_count,
            big_bps: self.big_bps,
            small_bps: self.small_bps,
            small_prize: self.small_prize,
            max_small: self.max_small,
        }
    }
}

/// The admin settings with program bounds. A Tournament snapshots them when it opens.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub struct Settings {
    pub purchase_fee_bps: u16,
    pub cashout_fee_bps: u16,
    pub prize_rules: PrizeRulesData,
    /// The Payout cap: USDO base units per TXP.
    pub max_payout_per_txp: u64,
    pub tournament_secs: i64,
    pub seal_grace_secs: i64,
    pub review_secs: i64,
    pub claim_secs: i64,
}

impl Settings {
    pub const SPACE: usize = 2 + 2 + PrizeRulesData::SPACE + 8 + 8 * 4;

    /// Every bound of the spec: fees under their ceilings, shares adding up to 100% with at most ten
    /// big prizes and 1 to 4,096 small prizes of at least 1 USDO, a Payout cap above zero and at most
    /// $1 per Gema played, and every duration in range.
    pub fn validate(&self) -> CoreResult<()> {
        let rules = self.prize_rules.rules();
        let ok = self.purchase_fee_bps <= MAX_PURCHASE_FEE_BPS
            && self.cashout_fee_bps <= MAX_CASHOUT_FEE_BPS
            && rules.validate().is_ok()
            && rules.max_small >= 1
            && (1..=MAX_PAYOUT_PER_TXP).contains(&self.max_payout_per_txp)
            && (MIN_TOURNAMENT_SECS..=MAX_TOURNAMENT_SECS).contains(&self.tournament_secs)
            && (MIN_SEAL_GRACE_SECS..=MAX_SEAL_GRACE_SECS).contains(&self.seal_grace_secs)
            && (0..=MAX_REVIEW_SECS).contains(&self.review_secs)
            && (MIN_CLAIM_SECS..=MAX_CLAIM_SECS).contains(&self.claim_secs);
        if ok {
            Ok(())
        } else {
            Err(CoreError::InvalidConfig)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The spec's starting values: 15% Purchase Fee, 5% Cash-out Fee, 25% / 10 × 2.5% / 50% in
    /// $100 prizes, Payout cap 19,000.
    pub(crate) fn proposal() -> Settings {
        Settings {
            purchase_fee_bps: 1_500,
            cashout_fee_bps: 500,
            prize_rules: PrizeRulesData {
                grand_bps: 2_500,
                big_count: 10,
                big_bps: 250,
                small_bps: 5_000,
                small_prize: 100 * USDO,
                max_small: 4_096,
            },
            max_payout_per_txp: 19_000,
            tournament_secs: 7 * 24 * 60 * 60,
            seal_grace_secs: 60 * 60,
            review_secs: 24 * 60 * 60,
            claim_secs: 30 * 24 * 60 * 60,
        }
    }

    #[test]
    fn a_20_gema_purchase_at_15_percent_keeps_3_and_pools_17() {
        assert_eq!(
            purchase(20 * GEMA, 1_500, 1_500),
            Ok(Purchase {
                fee: 3 * USDO,
                to_pool: 17 * USDO
            })
        );
    }

    #[test]
    fn the_worked_example_purchases_pool_25_50() {
        let ana = purchase(20 * GEMA, 1_500, 1_500).unwrap();
        let ben = purchase(10 * GEMA, 1_500, 1_500).unwrap();
        assert_eq!(ana.fee + ben.fee, 4_500_000);
        assert_eq!(ana.to_pool + ben.to_pool, 25_500_000);
    }

    #[test]
    fn a_purchase_fee_rounds_up() {
        assert_eq!(fee_ceil(7_000_000, 1_555), Ok(1_088_500));
        // 7,000,001 × 15.55% = 1,088,500.1555
        assert_eq!(fee_ceil(7_000_001, 1_555), Ok(1_088_501));
        assert_eq!(fee_ceil(1, 1), Ok(1));
        assert_eq!(fee_ceil(19, 500), Ok(1));
        assert_eq!(fee_ceil(0, 500), Ok(0));
    }

    #[test]
    fn a_purchase_must_be_whole_gemas_and_at_least_one() {
        assert_eq!(purchase(0, 0, 0), Err(CoreError::NotWholeGemas));
        assert_eq!(purchase(999_999, 0, 0), Err(CoreError::NotWholeGemas));
        assert_eq!(purchase(1_500_000, 0, 0), Err(CoreError::NotWholeGemas));
        assert!(purchase(GEMA, 0, 0).is_ok());
    }

    #[test]
    fn a_fee_above_the_signed_maximum_is_refused() {
        assert_eq!(purchase(GEMA, 1_501, 1_500), Err(CoreError::FeeAboveMax));
        assert!(purchase(GEMA, 1_000, 1_500).is_ok());
    }

    #[test]
    fn cashing_out_100_usdo_at_5_percent_pays_95() {
        assert_eq!(
            cash_out(100 * USDO, 500, 95 * USDO),
            Ok(CashOut {
                fee: 5 * USDO,
                received: 95 * USDO
            })
        );
    }

    #[test]
    fn a_cash_out_needs_one_usdo_and_honours_the_signed_minimum() {
        assert_eq!(cash_out(USDO - 1, 0, 0), Err(CoreError::BelowMinimum));
        assert_eq!(
            cash_out(100 * USDO, 500, 95 * USDO + 1),
            Err(CoreError::ReceivedBelowMin)
        );
        // the fee rounds up: 1.000019 USDO at 5% costs 50,001 units
        assert_eq!(
            cash_out(1_000_019, 500, 0),
            Ok(CashOut {
                fee: 50_001,
                received: 950_018
            })
        );
    }

    #[test]
    fn the_proposed_settings_are_inside_the_bounds() {
        assert_eq!(proposal().validate(), Ok(()));
    }

    #[test]
    fn every_setting_out_of_bounds_is_refused() {
        let bad: [fn(&mut Settings); 13] = [
            |s| s.purchase_fee_bps = 3_001,
            |s| s.cashout_fee_bps = 1_001,
            |s| s.prize_rules.small_bps = 4_999,
            |s| s.prize_rules.big_count = 11,
            |s| s.prize_rules.small_prize = USDO - 1,
            |s| s.prize_rules.max_small = 0,
            |s| s.prize_rules.max_small = 4_097,
            |s| s.max_payout_per_txp = 0,
            |s| s.max_payout_per_txp = 20_001,
            |s| s.tournament_secs = 3_599,
            |s| s.seal_grace_secs = 59,
            |s| s.review_secs = -1,
            |s| s.claim_secs = 0,
        ];
        for (i, change) in bad.iter().enumerate() {
            let mut s = proposal();
            change(&mut s);
            assert_eq!(s.validate(), Err(CoreError::InvalidConfig), "case {i}");
        }
        let mut edge = proposal();
        edge.purchase_fee_bps = 3_000;
        edge.cashout_fee_bps = 1_000;
        edge.max_payout_per_txp = 20_000;
        edge.tournament_secs = 3_600;
        assert_eq!(edge.validate(), Ok(()));
    }
}
