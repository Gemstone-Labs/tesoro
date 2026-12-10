//! Railcar's TXP: half of a head-to-head win's TXP per Gema, because a car
//! burns every entry aboard and pays only its last three off.

use crate::TXP_PER_GEMA_BURNED;

/// Shares of the car's TXP for the last one, two or three Players off, in basis
/// points, last off first.
const SHARES_BPS: [&[u64]; 3] = [&[10_000], &[7_000, 3_000], &[6_000, 2_500, 1_500]];

/// TXP for each placed Player, last off first. `seats` are the seats aboard at
/// departure, `entry_gemas` the whole-Gema entry, `placed` how many Players got
/// off before Impact (only the last three count). Nobody placed means the ride
/// refunds: no TXP. Each share is rounded down and the leftover goes to the
/// last off, so a car hands out exactly 50 TXP per Gema aboard. `None` only
/// when that budget does not fit in a `u64`.
pub fn railcar_txp(seats: u32, entry_gemas: u64, placed: u32) -> Option<Vec<u64>> {
    let places = placed.min(3) as usize;
    if places == 0 {
        return Some(Vec::new());
    }
    let budget = u64::from(seats)
        .checked_mul(entry_gemas)?
        .checked_mul(TXP_PER_GEMA_BURNED)?;
    let mut txp = SHARES_BPS[places - 1]
        .iter()
        .map(|bps| u64::try_from(u128::from(budget) * u128::from(*bps) / 10_000).ok())
        .collect::<Option<Vec<u64>>>()?;
    let handed = txp.iter().try_fold(0u64, |sum, t| sum.checked_add(*t))?;
    txp[0] = txp[0].checked_add(budget.checked_sub(handed)?)?;
    Some(txp)
}
