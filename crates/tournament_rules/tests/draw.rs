use sha2::{Digest, Sha256};
use tournament_rules::draw::{drawn_point, drawn_point_preimage, DRAW_DOMAIN};

const PROGRAM: [u8; 32] = {
    let mut id = [0u8; 32];
    let mut i = 0;
    while i < 32 {
        id[i] = i as u8;
        i += 1;
    }
    id
};
const RANDOMNESS: [u8; 32] = [0xab; 32];

fn point(tournament: u64, prize: u32, attempt: u32, total: u64) -> Option<u64> {
    let digest: [u8; 32] = Sha256::digest(drawn_point_preimage(
        &PROGRAM,
        tournament,
        &RANDOMNESS,
        prize,
        attempt,
    ))
    .into();
    drawn_point(&digest, total)
}

// Expected values computed independently with Python's hashlib (see the vectors note in tests/vectors.rs).
#[test]
fn the_drawn_point_matches_an_independent_sha256_computation() {
    assert_eq!(point(7, 0, 0, 10_000_000), Some(4_331_192));
    assert_eq!(point(7, 311, 0, 10_000_000), Some(2_684_289));
    assert_eq!(point(7, 0, 1, 10_000_000), Some(8_481_287));
}

#[test]
fn the_preimage_is_domain_program_tournament_randomness_prize_attempt_little_endian() {
    let pre = drawn_point_preimage(&PROGRAM, 7, &RANDOMNESS, 311, 2);
    assert_eq!(pre.len(), 94);
    assert_eq!(&pre[..14], DRAW_DOMAIN);
    assert_eq!(&pre[14..46], &PROGRAM);
    assert_eq!(&pre[46..54], &7u64.to_le_bytes());
    assert_eq!(&pre[54..86], &RANDOMNESS);
    assert_eq!(&pre[86..90], &311u32.to_le_bytes());
    assert_eq!(&pre[90..94], &2u32.to_le_bytes());
}

#[test]
fn a_tournament_with_no_txp_has_no_drawn_point() {
    assert_eq!(point(8, 0, 0, 0), None);
    assert_eq!(point(8, 0, 0, 1), Some(0));
}
