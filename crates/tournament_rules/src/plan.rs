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
}

impl PrizeRules {
    /// The program's bounds on prize rules: shares add up to exactly 100%, at
    /// most ten big prizes, small prizes of at least 1 USDO, at most 4,096.
    pub fn validate(&self) -> Result<(), PlanError> {
        let total = u32::from(self.grand_bps)
            + u32::from(self.big_bps) * u32::from(self.big_count)
            + u32::from(self.small_bps);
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

/// Plans the prizes for `frozen` USDO base units. Each share is rounded down;
/// whatever is not promised is the remainder.
pub fn prize_plan(frozen: u64, rules: &PrizeRules) -> Result<PrizePlan, PlanError> {
    rules.validate()?;
    let share = |bps: u16| (u128::from(frozen) * u128::from(bps) / 10_000) as u64;
    let grand = share(rules.grand_bps);
    let big_each = share(rules.big_bps);
    let small_count =
        (share(rules.small_bps) / rules.small_prize).min(u64::from(rules.max_small)) as u32;
    let promised =
        grand + big_each * u64::from(rules.big_count) + rules.small_prize * u64::from(small_count);
    Ok(PrizePlan {
        grand,
        big_each,
        big_count: rules.big_count,
        small_prize: rules.small_prize,
        small_count,
        remainder: frozen - promised,
    })
}
