//! Pure Railcar rules (rules round 2, decisions Q40): everything is a function of the 32-byte
//! VRF output, the Brake presses and the entry. Integer math only; the TypeScript engine in
//! `app/src/games/railcar/engine.ts` matches it bit for bit (`tests/vectors.json`).
//!
//! Units: times are milliseconds, track positions are milliseconds at full speed ("track ms").
//! Full speed advances one track ms per real ms; while a Brake is active, half of one.

use core::num::NonZeroU64;

/// No Bomb before this, in track ms (the safe part of every ride).
pub const MIN_CRASH_MS: u32 = 5_000;
/// Slowest a ride can end, in track ms (the cap almost never binds: about 1 draw in 9 billion).
pub const MAX_CRASH_MS: u32 = 120_000;
/// Median of the random part, in ms: after the safe part the Bomb's time is a Weibull draw of
/// shape 2 (its chance per second rises in a straight line), so half of all rides end by
/// `MIN_CRASH_MS + MEDIAN_MS` = 25 s, 9 in 10 by 41 s and about 1 in 190 passes 60 s.
pub const MEDIAN_MS: u64 = 20_000;
/// One Brake slows the car for this long (real ms).
pub const BRAKE_MS: u32 = 5_000;
/// A ride ends no later than this in real time.
pub const RIDE_CAP_MS: u32 = 600_000;

pub const SCREW_LEAD: (u32, u32) = (9_000, 18_000);
pub const BOLT_LEAD: (u32, u32) = (5_000, 9_000);
pub const SPARK_LEAD: (u32, u32) = (3_000, 5_000);
/// Later Tells are not promised (decisions Q39): a ride shows the bolt and panel on 3 rides in
/// 4 and the sparks on 2 rides in 3, each on its own (`(shows, of)`). The screws show on every
/// ride. A Tell that does not show is never announced: the Bomb can go off after the last one shown.
pub const BOLT_SHOWS: (u64, u64) = (3, 4);
pub const SPARK_SHOWS: (u64, u64) = (2, 3);
/// Track position of a Tell the ride does not show: no car gets there.
pub const NEVER_MS: u32 = u32::MAX;
pub const MAX_FALSE_SCREWS: usize = 4;
/// False screws fall between 1 and 9 s of track, at least `FALSE_SCREW_GAP_MS` before the real ones.
const FALSE_SCREW_AT_MS: (u32, u32) = (1_000, 9_000);
const FALSE_SCREW_GAP_MS: u32 = 1_000;

const _: () = assert!(BOLT_SHOWS.1 != 0 && SPARK_SHOWS.1 != 0);

/// Everything the 32 random bytes decide for one ride.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ride {
    pub crash_ms: u32,
    pub screw_lead_ms: u32,
    /// `None` when this ride does not show the bolt and panel.
    pub bolt_lead_ms: Option<u32>,
    /// `None` when this ride does not show the sparks.
    pub spark_lead_ms: Option<u32>,
    pub screw_at_ms: u32,
    pub bolt_at_ms: Option<u32>,
    pub spark_at_ms: Option<u32>,
    /// Zero past `false_len`.
    pub(crate) false_screws: [u32; MAX_FALSE_SCREWS],
    pub(crate) false_len: u8,
}

impl Ride {
    /// Positions of the false screws, ascending, all before the real screws.
    pub fn false_screws(&self) -> &[u32] {
        self.false_screws
            .get(..usize::from(self.false_len))
            .unwrap_or(&self.false_screws)
    }
}

/// `min(x, cap)`, for any width of `x`.
fn capped<T: TryInto<u32>>(x: T, cap: u32) -> u32 {
    x.try_into().map_or(cap, |v| v.min(cap))
}

fn words(draw: &[u8; 32]) -> [u64; 4] {
    let words: [[u8; 8]; 4] = bytemuck::cast(*draw);
    words.map(u64::from_le_bytes)
}

fn splitmix(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// `-log2(U)` in Q32 for `U = (w + 1) / 2^64`, so the result is in `[0, 64]`.
/// 32 squaring steps; deterministic integer arithmetic only.
fn neg_log2_q32(w: u64) -> u64 {
    // U = 1
    let Some(v) = w.checked_add(1) else {
        return 0;
    };
    // v = 2^(63 - zeros) * (mantissa / 2^63), so -log2 U = zeros + 1 - log2(mantissa / 2^63)
    let zeros = v.leading_zeros();
    let mut frac = 0u32;
    if !v.is_power_of_two() {
        let mut m = v << zeros; // mantissa in [2^63, 2^64)
        for _ in 0..32 {
            let square = u128::from(m).saturating_mul(u128::from(m));
            frac <<= 1;
            m = match u64::try_from(square >> 63) {
                Ok(below_two) => below_two,
                Err(_) => {
                    frac |= 1;
                    (square >> 64) as u64
                }
            };
        }
    }
    (u64::from(zeros).saturating_add(1) << 32).saturating_sub(u64::from(frac))
}

/// `floor(sqrt(n))`, one bit at a time from the top (shifts and compares only: no 128-bit
/// division, which the SBF target has no cheap builtin for). `root` only holds bits above `bit`,
/// so `root | bit` is their sum.
fn isqrt(n: u128) -> u128 {
    let mut rest = n;
    let mut root = 0u128;
    let mut bit = 1u128 << 126;
    while bit > rest {
        bit >>= 2;
    }
    while bit != 0 {
        let trial = root | bit;
        root >>= 1;
        if let Some(left) = rest.checked_sub(trial) {
            rest = left;
            root |= bit;
        }
        bit >>= 2;
    }
    root
}

/// Crash point in track ms from the first word of the draw: the safe part, then
/// `MEDIAN_MS * sqrt(-log2 U)` (a Weibull of shape 2 whose median is `MEDIAN_MS`), capped.
/// `sqrt(-log2 U)` is taken in Q32: the square root of the Q32 log shifted up by 32 bits.
fn crash_from(w: u64) -> u32 {
    let root_q32 = isqrt(u128::from(neg_log2_q32(w)) << 32);
    let extra = u128::from(MEDIAN_MS).saturating_mul(root_q32) >> 32;
    MIN_CRASH_MS
        .saturating_add(capped(extra, MAX_CRASH_MS))
        .min(MAX_CRASH_MS)
}

/// `lo + w mod (hi - lo + 1)`: a value in `lo..=hi`.
fn lead(w: u64, (lo, hi): (u32, u32)) -> u32 {
    let span = NonZeroU64::MIN.saturating_add(u64::from(hi.abs_diff(lo)));
    capped(u64::from(lo).saturating_add(w % span), hi)
}

/// Derive the whole ride from the VRF output.
pub fn ride(draw: &[u8; 32]) -> Ride {
    let [w0, w1, w2, w3] = words(draw);
    let crash_ms = crash_from(w0);
    let screw_lead_ms = lead(w1, SCREW_LEAD);
    let at = |l: u32| crash_ms.saturating_sub(l);
    let screw_at_ms = at(screw_lead_ms);

    let mut s = w1 ^ w2.rotate_left(21) ^ w3.rotate_left(42) ^ w0.rotate_left(7);
    let count = match splitmix(&mut s) % 3 {
        0 => 2,
        1 => 3,
        _ => 4,
    };
    // the candidates not drawn sort last and are not taken
    let mut candidates = [u32::MAX; MAX_FALSE_SCREWS];
    for c in candidates.iter_mut().take(count) {
        *c = lead(splitmix(&mut s), FALSE_SCREW_AT_MS);
    }
    candidates.sort_unstable();
    let mut false_screws = [0u32; MAX_FALSE_SCREWS];
    let mut false_len = 0u8;
    let before_real = candidates.iter().take(count).filter(|c| {
        screw_at_ms
            .checked_sub(FALSE_SCREW_GAP_MS)
            .is_some_and(|last| **c <= last)
    });
    for (slot, c) in false_screws.iter_mut().zip(before_real) {
        *slot = *c;
        false_len = false_len.saturating_add(1);
    }
    // Drawn after the false screws, so the crash point, the leads and the false screws of a
    // draw are what they were before Tells could be absent.
    let mut shows = |(n, of): (u64, u64)| splitmix(&mut s).checked_rem(of).is_some_and(|r| r < n);
    let bolt_lead_ms = shows(BOLT_SHOWS).then(|| lead(w2, BOLT_LEAD));
    let spark_lead_ms = shows(SPARK_SHOWS).then(|| lead(w3, SPARK_LEAD));

    Ride {
        crash_ms,
        screw_lead_ms,
        bolt_lead_ms,
        spark_lead_ms,
        screw_at_ms,
        bolt_at_ms: bolt_lead_ms.map(at),
        spark_at_ms: spark_lead_ms.map(at),
        false_screws,
        false_len,
    }
}

/// Slow periods `[start, end)` in real ms from Brake presses (ascending times,
/// real ms since departure). A press during a slow period extends it by 5 s.
fn slow_periods(brakes: &[u32]) -> Vec<(u64, u64)> {
    let mut out: Vec<(u64, u64)> = Vec::new();
    for p in brakes.iter().copied().map(u64::from) {
        match out.last_mut() {
            Some(last) if p < last.1 => last.1 = last.1.saturating_add(u64::from(BRAKE_MS)),
            _ => out.push((p, p.saturating_add(u64::from(BRAKE_MS)))),
        }
    }
    out
}

/// Track position (track ms, rounded down) after `t` real ms.
pub fn position_ms(brakes: &[u32], t: u32) -> u32 {
    let now = u64::from(t);
    let slowed: u64 = slow_periods(brakes)
        .iter()
        .map(|&(s, e)| e.min(now).saturating_sub(s.min(now)))
        .sum();
    capped(now.saturating_mul(2).saturating_sub(slowed) / 2, t)
}

/// First real ms at which the car has travelled `crash_ms` track ms, capped at
/// the ten-minute ride limit.
pub fn impact_ms(brakes: &[u32], crash_ms: u32) -> u32 {
    // Half track ms: fast advances 2 per real ms, slow 1.
    let mut remaining = u64::from(crash_ms).saturating_mul(2);
    let mut cursor = 0u64;
    for (s, e) in slow_periods(brakes) {
        let fast = s.saturating_sub(cursor).saturating_mul(2);
        match remaining.checked_sub(fast) {
            Some(left) if left > 0 => remaining = left,
            _ => break,
        }
        match remaining.checked_sub(e.saturating_sub(s)) {
            Some(left) if left > 0 => remaining = left,
            _ => return capped(s.saturating_add(remaining), RIDE_CAP_MS),
        }
        cursor = e;
    }
    capped(cursor.saturating_add(remaining.div_ceil(2)), RIDE_CAP_MS)
}
