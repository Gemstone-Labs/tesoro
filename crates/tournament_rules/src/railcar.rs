//! Railcar's TXP: a car hands out 50 TXP per Gema aboard at departure (half of
//! the 100 TXP per Gema a head-to-head win earns), shared by the last Players
//! off, always in whole TXP.

use crate::TXP_PER_GEMA_BURNED;

/// Shares of the car's TXP for the last one, two or three Players off, in basis
/// points, last off first.
const SHARES_BPS: [&[u64]; 3] = [&[10_000], &[7_000, 3_000], &[6_000, 2_500, 1_500]];

/// TXP for each placed Player, last off first. `seats` are the seats aboard at
/// departure, `entry_gemas` the whole-Gema entry, `placed` how many Players got
/// off before Impact (only the last three count). No placed Player means the
/// ride refunds: no TXP. Each share is rounded down; the leftover goes to the
/// last off, so a car never hands out more than its budget.
pub fn railcar_txp(seats: u32, entry_gemas: u64, placed: u32) -> Vec<u64> {
    let places = placed.min(3) as usize;
    if places == 0 {
        return Vec::new();
    }
    let budget = u64::from(seats)
        .saturating_mul(entry_gemas)
        .saturating_mul(TXP_PER_GEMA_BURNED);
    let mut txp: Vec<u64> = SHARES_BPS[places - 1]
        .iter()
        .map(|bps| (u128::from(budget) * u128::from(*bps) / 10_000) as u64)
        .collect();
    let handed: u64 = txp.iter().sum();
    txp[0] += budget - handed;
    txp
}
