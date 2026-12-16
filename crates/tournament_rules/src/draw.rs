//! The drawn point: where on the Tournament's TXP line a prize lands.
//!
//! Sealing lays every TXP record end to end from 0 to the total. Prize number
//! `i` (`PrizePlan::number`), attempt `a`, lands on
//! `u128_le(sha256(preimage)[0..16]) mod total`, and the record whose `[start, start + txp)` holds that point wins. The caller hashes
//! (the program with the sha256 syscall, the app and keeper with their own
//! sha256), so this crate stays free of hashing code. Modulo bias is below
//! 2^-64 because the total fits in 64 bits.

/// Hash once per newly sealed record, starting from 32 zero bytes. The Account owns
/// the range. Exclusions happen later, during review, so they are outside this hash.
pub fn record_preimage(previous: &[u8; 32], account: &[u8; 32], start: u64, txp: u64) -> [u8; 80] {
    let mut bytes = [0; 80];
    bytes[..32].copy_from_slice(previous);
    bytes[32..64].copy_from_slice(account);
    bytes[64..72].copy_from_slice(&start.to_le_bytes());
    bytes[72..].copy_from_slice(&txp.to_le_bytes());
    bytes
}

/// Domain separator for drawn points.
pub const DRAW_DOMAIN: &[u8; 14] = b"tesoro-draw-v1";

/// Length of [`drawn_point_preimage`]'s output.
pub const PREIMAGE_LEN: usize = 14 + 32 + 8 + 32 + 4 + 4;

/// `domain ‖ program id ‖ tournament (u64 LE) ‖ randomness ‖ prize (u32 LE) ‖ attempt (u32 LE)`.
pub fn drawn_point_preimage(
    program_id: &[u8; 32],
    tournament: u64,
    randomness: &[u8; 32],
    prize: u32,
    attempt: u32,
) -> [u8; PREIMAGE_LEN] {
    let mut out = [0u8; PREIMAGE_LEN];
    let parts: [&[u8]; 6] = [
        DRAW_DOMAIN,
        program_id,
        &tournament.to_le_bytes(),
        randomness,
        &prize.to_le_bytes(),
        &attempt.to_le_bytes(),
    ];
    for (slot, byte) in out.iter_mut().zip(parts.into_iter().flatten()) {
        *slot = *byte;
    }
    out
}

/// The point a prize lands on, from the sha256 digest of its preimage. `None`
/// when the Tournament has no TXP (no draw happens).
pub fn drawn_point(digest: &[u8; 32], total_txp: u64) -> Option<u64> {
    if total_txp == 0 {
        return None;
    }
    let mut low = [0u8; 16];
    low.copy_from_slice(&digest[..16]);
    let point = u128::from_le_bytes(low).checked_rem(u128::from(total_txp))?;
    u64::try_from(point).ok()
}

/// Who answers the draw's randomness request in a window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    MagicBlock,
    /// ORAO VRF classic, the backup.
    Orao,
}

/// How long a MagicBlock window lasts (its queue drops a request after 120 s).
pub const MAGICBLOCK_WINDOW_SECS: i64 = 150;
/// How long an ORAO window lasts.
pub const ORAO_WINDOW_SECS: i64 = 600;
/// MagicBlock alone answers for this long after the draw starts.
pub const MAGICBLOCK_ONLY_SECS: i64 = 3_600;
/// After that hour: one ORAO window, then one MagicBlock window.
const PAIR_SECS: i64 = ORAO_WINDOW_SECS + MAGICBLOCK_WINDOW_SECS;

/// One answer window of a draw: at most one request in it, made to its provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DrawWindow {
    /// Counts from 0 at the draw's start; also the MagicBlock request's nonce.
    pub index: u64,
    pub provider: Provider,
    /// Seconds after the draw's start at which the window ends (exclusive).
    pub end: i64,
}

/// The window `elapsed` seconds after the draw started. The first hour is MagicBlock's in 150 s
/// windows; then, with a backup, ORAO (600 s) and MagicBlock (150 s) take turns; without one,
/// MagicBlock keeps 150 s windows. `None` before the start (or past `i64` time).
pub fn draw_window(elapsed: i64, backup: bool) -> Option<DrawWindow> {
    if elapsed < 0 {
        return None;
    }
    if !backup || elapsed < MAGICBLOCK_ONLY_SECS {
        let index = elapsed / MAGICBLOCK_WINDOW_SECS;
        return Some(DrawWindow {
            index: u64::try_from(index).ok()?,
            provider: Provider::MagicBlock,
            end: index.checked_add(1)?.checked_mul(MAGICBLOCK_WINDOW_SECS)?,
        });
    }
    let k = elapsed.checked_sub(MAGICBLOCK_ONLY_SECS)?;
    let (j, r) = (k / PAIR_SECS, k % PAIR_SECS);
    let pair_start = MAGICBLOCK_ONLY_SECS.checked_add(j.checked_mul(PAIR_SECS)?)?;
    let first = u64::try_from(MAGICBLOCK_ONLY_SECS / MAGICBLOCK_WINDOW_SECS).ok()?;
    let index = first.checked_add(u64::try_from(j).ok()?.checked_mul(2)?)?;
    Some(if r < ORAO_WINDOW_SECS {
        DrawWindow {
            index,
            provider: Provider::Orao,
            end: pair_start.checked_add(ORAO_WINDOW_SECS)?,
        }
    } else {
        DrawWindow {
            index: index.checked_add(1)?,
            provider: Provider::MagicBlock,
            end: pair_start.checked_add(PAIR_SECS)?,
        }
    })
}
