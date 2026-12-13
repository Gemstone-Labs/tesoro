//! The ride on a Table, without accounts or clock: what a signal, a tick (with or without a
//! Brake), a Jump and the end of a ride do to the public Table given the private Vault, and the
//! result core is sent.
//!
//! **Constant work on secrets.** Anyone can simulate a transaction against the private Vault and
//! read its error code, including "compute budget exceeded" under a limit they choose (see
//! `.scratch/railcar/07-brake-decision.md`). So every comparison on Vault values in a signal, a
//! tick or a Jump is arithmetic (`below`, `pick`), not a branch, and the only branches taken on
//! them are ones whose result is public in the same transaction (the ride ends). The LiteSVM
//! tests hold the compiled program to equal compute units across Brake schedules.

use crate::engine::{BRAKE_MS, RIDE_CAP_MS};
use crate::state::*;
use tesoro_core::instructions::many_seat::ManySeatResult;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RideError {
    /// No such seat on this ride, or the seat is not this Player's.
    NotAPlayer,
    AlreadyJumped,
    Math,
}

/// -1 when `a < b`, else 0 (no branch; |values| < 2^62). `black_box` on the input keeps LLVM
/// from seeing the subtraction cannot overflow (it then rewrites the sign shift as a compare and
/// a jump, which the compute-unit test caught), and on the output from folding the mask's use
/// into a select (a jump on sBPF), as Vanguard's `ct` helpers do.
#[inline(always)]
fn below(a: i64, b: i64) -> i64 {
    core::hint::black_box(core::hint::black_box(a).wrapping_sub(b) >> 63)
}

/// The value in a narrower field, or `Math` when it does not fit (the tick and the signal keep
/// every value they write within its field).
fn narrow<T: TryFrom<i64>>(x: i64) -> Result<T, RideError> {
    T::try_from(x).map_err(|_| RideError::Math)
}

/// `a` where `mask` is -1, `b` where it is 0 (no branch).
#[inline(always)]
fn pick(mask: i64, a: i64, b: i64) -> i64 {
    b ^ ((a ^ b) & mask)
}

/// 1 when `a >= b`, else 0 (no branch).
#[inline(always)]
fn at_least(a: i64, b: i64) -> i64 {
    below(a, b).wrapping_add(1)
}

/// `2 * ms`: a position in half track ms.
#[inline(always)]
fn twice(ms: u32) -> i64 {
    i64::from(ms) << 1
}

/// `a * b`, which two `u64` cannot overflow.
fn wide_mul(a: u64, b: u64) -> u128 {
    u128::from(a).saturating_mul(u128::from(b))
}

/// Slots per thousand seconds at half pace.
const HALF_PACE_PER_KILOSEC: u64 = OUTAGE_RATIO_PERMILLE * SLOTS_PER_SEC;

/// Track position in half track ms at ride ms `t`, exact from the last Brake on: every press
/// added a 5 s slow piece after the earlier ones, so at `t` the car has lost half of the slow time
/// already run (`slow_total` minus what is left of the last piece).
pub fn half_position(v: &Vault, t: u32) -> i64 {
    let (total, end) = (i64::from(v.slow_total_ms), i64::from(v.slow_end_ms));
    let after = twice(t).wrapping_sub(total);
    let during = i64::from(t).wrapping_add(end).wrapping_sub(total);
    pick(below(after, during), during, after)
}

/// Real ms of the ride's Impact: the first ms at which the car has run the crash point, capped at
/// ten minutes. Same as `engine::impact_ms` over the presses (property-tested).
pub fn impact_ms(v: &Vault) -> u32 {
    let half_ms = (u64::from(v.crash_ms) << 1).saturating_add(u64::from(v.slow_total_ms));
    let fast = half_ms.div_ceil(2);
    let slow = half_ms.saturating_sub(u64::from(v.slow_end_ms));
    let t = fast.min(slow).min(u64::from(RIDE_CAP_MS));
    u32::try_from(t).unwrap_or(RIDE_CAP_MS)
}

/// Whether the rollup made fewer than half the slots it should over `secs` of clock, judged only
/// over at least `STALL_SECS` (Block Burst's `stalled`).
pub fn stalled(slots: u64, secs: u64) -> bool {
    secs >= STALL_SECS as u64 && wide_mul(slots, 1_000) < wide_mul(HALF_PACE_PER_KILOSEC, secs)
}

/// The outage rule at an observation (a signal or a Jump while riding) at `slot` and unix `ts`:
/// whether the rollup ran under half speed for 5 s since the pace mark, the last moment the ride
/// was on pace. Otherwise the mark moves here when the stretch since it ran faster than half pace
/// (the mark is the observation furthest ahead of half pace, so a slow stretch is measured from
/// its start however often transactions land). A slot or clock behind the mark is not judged.
pub fn pace(t: &mut Table, slot: u64, ts: i64) -> bool {
    let (mark_slot, mark_ts) = (t.pace_slot(), t.pace_ts());
    let Some(slots) = slot.checked_sub(mark_slot).filter(|_| ts >= mark_ts) else {
        return false;
    };
    let secs = ts.abs_diff(mark_ts);
    if stalled(slots, secs) {
        return true;
    }
    if wide_mul(slots, 1_000) > wide_mul(HALF_PACE_PER_KILOSEC, secs) {
        t.set_pace_slot(slot);
        t.set_pace_ts(ts);
    }
    false
}

/// A signal, a tick or the start of a Jump at `slot`: moves the public Tells (the screws heard,
/// false and real alike, and the later Tells shown), and says whether the car has hit the wall
/// (or the ride reached ten minutes). Nothing changes once it has.
pub fn advance(t: &mut Table, v: &Vault, slot: u64) -> Result<bool, RideError> {
    let ms = t.ride_ms(slot);
    let half = half_position(v, ms);
    let hit = at_least(half, twice(v.crash_ms)) | at_least(i64::from(ms), i64::from(RIDE_CAP_MS));
    if hit == 1 {
        return Ok(true);
    }
    // A Tell the ride does not show sits at `NEVER_MS`: the same comparison, never passed.
    let bolt = at_least(half, twice(v.bolt_at_ms));
    let sparks = at_least(half, twice(v.spark_at_ms));
    let len = i64::from(v.false_len);
    let mut screws = at_least(half, twice(v.screw_at_ms));
    for (k, at) in v.false_screws.iter().enumerate() {
        screws = screws.wrapping_add(at_least(half, twice(*at)) & below(k as i64, len));
    }
    let tell = bolt
        .wrapping_mul(i64::from(TELL_BOLT))
        .wrapping_add(sparks.wrapping_mul(i64::from(TELL_SPARKS)));
    let (tell, screws) = (narrow::<u8>(tell)?, narrow::<u8>(screws)?);
    t.tell |= tell;
    t.screws = t.screws.max(screws);
    Ok(false)
}

/// Table seat `i`'s tick at ride ms `ms` (before the Impact), with `brake` = 1 the Player's press.
/// The Brake counts when `brake`, the Player is aboard, every seat is bound and the Player has
/// not Braked on this ride; otherwise nothing changes. The same work runs either way (masks), so
/// neither a second Brake nor a tick without one can be told from a first Brake.
pub fn tick(
    t: &Table,
    v: &mut Vault,
    seat: &mut BrakeSeat,
    i: u8,
    ms: u32,
    brake: u8,
) -> Result<(), RideError> {
    let rider = t.seats.get(usize::from(i)).ok_or(RideError::NotAPlayer)?;
    let all_bound = at_least(i64::from(t.brakes_bound), i64::from(t.seated));
    let aboard = i64::from(rider.aboard());
    let fresh = i64::from((seat.used & 1) ^ 1);
    let go = i64::from(brake & 1) & aboard & all_bound & fresh;
    let on = go.wrapping_neg();
    let now = i64::from(ms);
    let end = i64::from(v.slow_end_ms);
    let start = pick(below(now, end), end, now);
    let slow_end = pick(on, start.wrapping_add(i64::from(BRAKE_MS)), end);
    let slow_total = i64::from(v.slow_total_ms).wrapping_add(go.wrapping_mul(i64::from(BRAKE_MS)));
    // `press_count` <= the seats that Braked; slot MAX_SEATS only takes a no-op write
    let k = v.press_count.min(MAX_SEATS);
    let count = i64::from(k).wrapping_add(go);
    let press = v.presses.get_mut(usize::from(k)).ok_or(RideError::Math)?;
    let press_seat = v
        .press_seat
        .get_mut(usize::from(k))
        .ok_or(RideError::Math)?;
    let press_ms = pick(on, now, i64::from(*press));
    let by = pick(on, i64::from(i), i64::from(*press_seat));
    let used = i64::from(seat.used) | go;
    let seat_ms = pick(on, now, i64::from(seat.press_ms));
    let (slow_end, slow_total, press_ms, by, count, used, seat_ms) = (
        narrow::<u32>(slow_end)?,
        narrow::<u32>(slow_total)?,
        narrow::<u32>(press_ms)?,
        narrow::<u8>(by)?,
        narrow::<u8>(count)?,
        narrow::<u8>(used)?,
        narrow::<u32>(seat_ms)?,
    );
    v.slow_end_ms = slow_end;
    v.slow_total_ms = slow_total;
    *press = press_ms;
    *press_seat = by;
    v.press_count = count;
    seat.used = used;
    seat.press_ms = seat_ms;
    Ok(())
}

/// Table seat `i` Jumps at `slot` (before the Impact). Returns whether nobody is aboard now.
pub fn jump(t: &mut Table, i: usize, slot: u64) -> Result<bool, RideError> {
    if i >= usize::from(t.seated) {
        return Err(RideError::NotAPlayer);
    }
    let ms = t.ride_ms(slot);
    let jumps = t.jumps;
    let seat = t.seats.get_mut(i).ok_or(RideError::NotAPlayer)?;
    if !seat.aboard() {
        return Err(RideError::AlreadyJumped);
    }
    let order = jumps.checked_add(1).ok_or(RideError::Math)?;
    seat.set_jump(order, ms);
    t.jumps = order;
    t.aboard = t.aboard.checked_sub(1).ok_or(RideError::Math)?;
    Ok(t.aboard == 0)
}

/// Ends the ride at ride ms `over_ms`: with nobody off every entry comes back, otherwise the last
/// three Jumps are placed (last off first) and every other seat, off early or aboard at Impact,
/// loses its entry (no Early-jump refund since rules round 2, decisions Q40: each seat's `refund`
/// stays 0).
pub fn conclude(t: &mut Table, v: &Vault, over_ms: u32, now: i64) {
    let mut places = [NO_SEAT; 3];
    let seated = t.seats.iter().take(usize::from(t.seated));
    for (s, i) in seated.zip(0..=u8::MAX) {
        // Jumps after this seat's: 0 for the last one off; `None` for a seat still aboard
        let later = t.jumps.checked_sub(s.order).filter(|_| !s.aboard());
        if let Some(place) = later.and_then(|n| places.get_mut(usize::from(n))) {
            *place = i;
        }
    }
    t.places = places;
    if t.jumps == 0 {
        t.outcome = OUTCOME_REFUND;
        t.reason = REASON_NOBODY_JUMPED;
    } else {
        t.outcome = OUTCOME_PLACED;
        t.reason = REASON_PLAYED;
    }
    finish(t, Some(v), over_ms, now);
}

/// The ride is void (the draw never came, or the rollup stalled): every entry back. `v` is the
/// Vault when the draw is in (it is revealed).
pub fn void(t: &mut Table, v: Option<&Vault>, reason: u8, now: i64) {
    t.places = [NO_SEAT; 3];
    t.outcome = OUTCOME_REFUND;
    t.reason = reason;
    finish(t, v, 0, now);
}

/// What the end of a ride makes public: the draw and every Brake (from the Vault's press list),
/// so that the engine can recompute the ride from the Table.
fn reveal(t: &mut Table, v: &Vault) {
    if !v.ready {
        return;
    }
    t.reveal_draw = v.draw;
    t.revealed = 1;
    for (&ms, &i) in v.pressed().iter().zip(&v.press_seat) {
        if let Some(s) = t.seats.get_mut(usize::from(i)) {
            s.reveal_brake(ms);
        }
    }
}

fn finish(t: &mut Table, v: Option<&Vault>, over_ms: u32, now: i64) {
    if let Some(v) = v {
        reveal(t, v);
    }
    t.phase = PHASE_OVER;
    t.dirty = 1;
    t.req_pending = 0;
    t.commit_tries = 0;
    t.set_over_ms(over_ms);
    t.set_over_at(now);
}

/// What core is told: every entry back, or the core seats of the last one to three off, last off
/// first (core burns every entry aboard and computes their TXP).
pub fn result(t: &Table) -> Option<ManySeatResult> {
    match t.outcome {
        OUTCOME_REFUND => Some(ManySeatResult::Refund),
        OUTCOME_PLACED => {
            let seats = t
                .places
                .iter()
                .filter(|p| **p != NO_SEAT)
                .map(|&p| t.seats.get(usize::from(p)).map(|s| s.seat))
                .collect::<Option<_>>()?;
            Some(ManySeatResult::Placed { seats })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests;
