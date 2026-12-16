//! Railcar's TXP: half of a head-to-head win's TXP per Gema, because a car
//! burns every entry aboard and pays only its last three off.

use crate::TXP_PER_GEMA_BURNED;

/// Shares of the car's TXP for the last one, two or three Players off, in basis
/// points, last off first. Nobody placed has no shares.
fn shares_bps(placed: u32) -> &'static [u64] {
    match placed {
        0 => &[],
        1 => &[10_000],
        2 => &[7_000, 3_000],
        _ => &[6_000, 2_500, 1_500],
    }
}

/// TXP for each placed Player, last off first. `seats` are the seats aboard at
/// departure, `entry_gemas` the whole-Gema entry, `placed` how many Players got
/// off before Impact (only the last three count). Nobody placed means the ride
/// refunds: no TXP. Each share is rounded down and the leftover goes to the
/// last off, so a car hands out exactly 50 TXP per Gema aboard. `None` only
/// when that budget does not fit in a `u64`.
pub fn railcar_txp(seats: u32, entry_gemas: u64, placed: u32) -> Option<Vec<u64>> {
    let shares = shares_bps(placed);
    if shares.is_empty() {
        return Some(Vec::new());
    }
    let budget = u64::from(seats)
        .checked_mul(entry_gemas)?
        .checked_mul(TXP_PER_GEMA_BURNED)?;
    let mut txp = shares
        .iter()
        .map(|bps| {
            let share = u128::from(budget).checked_mul(u128::from(*bps))? / 10_000;
            u64::try_from(share).ok()
        })
        .collect::<Option<Vec<u64>>>()?;
    let handed = txp.iter().try_fold(0u64, |sum, t| sum.checked_add(*t))?;
    let last_off = txp.first_mut()?;
    *last_off = last_off.checked_add(budget.checked_sub(handed)?)?;
    Some(txp)
}
