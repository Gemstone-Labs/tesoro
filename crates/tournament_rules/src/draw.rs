//! The drawn point: where on the Tournament's TXP line a prize lands.
//!
//! Sealing lays every TXP record end to end from 0 to the total. Prize number
//! `i` (`PrizePlan::number`), attempt `a`, lands on
//! `u128_le(sha256(preimage)[0..16]) mod total`, and the record whose `[start, start + txp)` holds that point wins. The caller hashes
//! (the program with the sha256 syscall, the app and keeper with their own
//! sha256), so this crate stays free of hashing code. Modulo bias is below
//! 2^-64 because the total fits in 64 bits.

/// Domain separator, first in every preimage.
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
    let mut at = 0;
    for part in parts {
        out[at..at + part.len()].copy_from_slice(part);
        at += part.len();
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
    Some((u128::from_le_bytes(low) % u128::from(total_txp)) as u64)
}
