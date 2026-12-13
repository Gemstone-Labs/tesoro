//! The prize plan of one Tournament: computed once, when the draw is requested,
//! from the frozen prize money and the rules snapshot taken when the Tournament
//! opened.

/// One USDO (and one Gema, and one USDC) in base units.
pub const USDO: u64 = 1_000_000;

/// The prize rules a Tournament snapshots when it opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PrizeRules {
    /// The grand prize's share of the frozen amount, in basis points.
    pub grand_bps: u16,
    /// How many big prizes after the grand prize.
    pub big_count: u8,
    /// Each big prize's share, in basis points.
    pub big_bps: u16,
    /// The share paid out as small prizes of `small_prize` each.
    pub small_bps: u16,
    /// One small prize, in USDO base units.
    pub small_prize: u64,
    /// The most small prizes one Tournament pays.
    pub max_small: u32,
}

/// The most big prizes after the grand prize.
pub const MAX_BIG_PRIZES: u8 = 10;
/// The most small prizes a Tournament may promise.
pub const MAX_SMALL_PRIZES: u32 = 4_096;

/// Why a set of prize rules is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlanError {
    SharesNot100Percent,
    TooManyBigPrizes,
    SmallPrizeTooSmall,
    TooManySmallPrizes,
    /// Arithmetic out of range: cannot happen for rules that pass `validate`.
    Overflow,
}

impl PrizeRules {
    /// The program's bounds on prize rules: shares add up to exactly 100%, at
    /// most ten big prizes, small prizes of at least 1 USDO, at most 4,096.
    pub fn validate(&self) -> Result<(), PlanError> {
        let total = u32::from(self.big_bps)
            .checked_mul(u32::from(self.big_count))
            .and_then(|bigs| bigs.checked_add(u32::from(self.grand_bps)))
            .and_then(|sum| sum.checked_add(u32::from(self.small_bps)))
            .ok_or(PlanError::Overflow)?;
        if total != 10_000 {
            return Err(PlanError::SharesNot100Percent);
        }
        if self.big_count > MAX_BIG_PRIZES {
            return Err(PlanError::TooManyBigPrizes);
        }
        if self.small_prize < USDO {
            return Err(PlanError::SmallPrizeTooSmall);
        }
        if self.max_small > MAX_SMALL_PRIZES {
            return Err(PlanError::TooManySmallPrizes);
        }
        Ok(())
    }
}

/// What a Tournament pays: every amount in USDO base units.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PrizePlan {
    pub grand: u64,
    pub big_each: u64,
    pub big_count: u8,
    pub small_prize: u64,
    pub small_count: u32,
    /// Frozen amount minus every promised prize: goes to the Rollover.
    pub remainder: u64,
}

/// One prize of a plan.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Prize {
    Grand,
    /// Big prize `j`, from 0.
    Big(u8),
    /// Small prize `k`, from 0.
    Small(u32),
}

impl PrizePlan {
    /// The prize number the drawn point hashes: 0 for the grand prize, then
    /// 1..=big_count, then the small prizes. `None` for a prize the plan does
    /// not promise.
    pub fn number(&self, prize: Prize) -> Option<u32> {
        let bigs = u32::from(self.big_count);
        match prize {
            Prize::Grand if self.grand > 0 => Some(0),
            Prize::Big(j) if j < self.big_count && self.big_each > 0 => {
                1u32.checked_add(u32::from(j))
            }
            Prize::Small(k) if k < self.small_count => 1u32.checked_add(bigs)?.checked_add(k),
            _ => None,
        }
    }
}

/// What a Tournament's draw freezes (the Payout cap): the Pool and the Rollover together, but no
/// more than `max_payout_per_txp` USDO base units per TXP. No TXP freezes nothing.
pub fn frozen_prize_money(
    pool: u64,
    rollover: u64,
    total_txp: u64,
    max_payout_per_txp: u64,
) -> u64 {
    // `None` stands for an amount above `u64::MAX`.
    let available = pool.checked_add(rollover);
    let cap = total_txp.checked_mul(max_payout_per_txp);
    match (available, cap) {
        (Some(available), Some(cap)) => available.min(cap),
        (available, cap) => available.or(cap).unwrap_or(u64::MAX),
    }
}

/// Plans the prizes for `frozen` USDO base units over `total_txp`. Each share
/// is rounded down; whatever is not promised is the remainder. Small prizes are
/// `small_prize` each, up to `max_small` of them; when more would fit, each of
/// the `max_small` grows to the small share divided among them, rounded down to
/// whole USDO. With no TXP nothing is drawn and the whole amount is the remainder.
pub fn prize_plan(frozen: u64, total_txp: u64, rules: &PrizeRules) -> Result<PrizePlan, PlanError> {
    rules.validate()?;
    if total_txp == 0 {
        return Ok(PrizePlan {
            grand: 0,
            big_each: 0,
            big_count: 0,
            small_prize: rules.small_prize,
            small_count: 0,
            remainder: frozen,
        });
    }
    let share = |bps: u16| -> Result<u64, PlanError> {
        let part = u128::from(frozen)
            .checked_mul(u128::from(bps))
            .ok_or(PlanError::Overflow)?
            / 10_000;
        u64::try_from(part).map_err(|_| PlanError::Overflow)
    };
    let grand = share(rules.grand_bps)?;
    let big_each = share(rules.big_bps)?;
    let small_share = share(rules.small_bps)?;
    let max_small = u64::from(rules.max_small);
    let fits = small_share
        .checked_div(rules.small_prize)
        .ok_or(PlanError::Overflow)?;
    // When the count limit binds, the limit's prizes share the small share in whole USDO.
    let (small_prize, small_count) = if max_small > 0 && fits > max_small {
        let grown = small_share
            .checked_div(max_small)
            .and_then(|each| each.checked_div(USDO))
            .and_then(|whole| whole.checked_mul(USDO))
            .ok_or(PlanError::Overflow)?;
        (grown.max(rules.small_prize), rules.max_small)
    } else {
        (
            rules.small_prize,
            u32::try_from(fits.min(max_small)).map_err(|_| PlanError::Overflow)?,
        )
    };
    let promised = big_each
        .checked_mul(u64::from(rules.big_count))
        .and_then(|big| big.checked_add(grand))
        .and_then(|sum| sum.checked_add(small_prize.checked_mul(u64::from(small_count))?))
        .ok_or(PlanError::Overflow)?;
    Ok(PrizePlan {
        grand,
        big_each,
        big_count: rules.big_count,
        small_prize,
        small_count,
        remainder: frozen.checked_sub(promised).ok_or(PlanError::Overflow)?,
    })
}
