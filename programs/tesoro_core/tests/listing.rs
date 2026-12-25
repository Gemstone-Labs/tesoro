//! Listing a Game and recording its build against the built program: the hash covers the
//! executable bytes without the zeros the loader's `ExtendProgram` appends, however many those are.
#![allow(clippy::result_large_err)]

mod common;

use common::*;
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use tesoro_core::error::TesoroError;

/// A later deploy slot for the forged Game.
const LATER_SLOT: u64 = GAME_SLOT + 50;
/// The account size above which `code_hash` refused at 4daa160f.
const OLD_CAP: usize = 1_800_000;
/// The largest account the runtime allows: a ProgramData cannot grow past it.
const MAX_ACCOUNT: usize = 10 * 1024 * 1024;
const HEADER: usize = 45;

fn stranger(env: &mut Env) -> Keypair {
    let k = Keypair::new();
    env.svm.airdrop(&k.pubkey(), 10 * SOL).unwrap();
    k
}

/// 300 KB of executable bytes with no zero in them.
fn code_300k() -> Vec<u8> {
    (0..300_000u32).map(|i| (i % 251) as u8 + 1).collect()
}

/// A Game of 300 KB, listed at `GAME_SLOT`, and one Player with 20 Gemas.
fn listed_300k() -> (Env, Person, Vec<u8>) {
    listed_with(code_300k())
}

/// A Game whose executable bytes are `code`, listed at `GAME_SLOT`, and one Player with 20 Gemas.
fn listed_with(code: Vec<u8>) -> (Env, Person, Vec<u8>) {
    let mut env = Env::new();
    env.deploy_game(GAME_SLOT, &code, 0);
    let hash = code_hash(&env.svm, s(GAME));
    env.list_game_as(LISTED_FOR_EVER, hash).unwrap();
    println!("list_game, {} code bytes: {} CU", code.len(), env.last_cu);
    let ana = env.player_with(20 * ONE);
    (env, ana, code)
}

#[test]
fn zeros_appended_past_1_800_000_bytes_do_not_stop_refresh_listing() {
    let (mut env, ana, code) = listed_300k();
    env.open(&ana, ONE, false).unwrap();
    // a stranger pads the program: 1,900,000 bytes of account data, the same code, a new slot
    env.extend_game(LATER_SLOT, 1_900_000 - HEADER - code.len());
    assert!(1_900_000 > OLD_CAP);
    // the listing is in force and only waits for a refresh: the error says which
    assert_eq!(
        code_of(env.open(&ana, ONE, false)),
        te(TesoroError::BuildNotRecorded)
    );
    let anyone = stranger(&mut env);
    env.refresh_listing(&anyone).unwrap();
    println!(
        "refresh_listing, 300 KB of code in 1.9 MB: {} CU",
        env.last_cu
    );
    assert_eq!(env.game().approved_slot, LATER_SLOT);
    env.open(&ana, ONE, false).unwrap();
}

#[test]
fn the_admin_lists_a_program_padded_past_1_800_000_bytes() {
    let (mut env, ana, code) = listed_300k();
    env.extend_game(LATER_SLOT, 1_900_000 - HEADER - code.len());
    let hash = code_hash(&env.svm, s(GAME));
    env.list_game_as(LISTED_FOR_EVER, hash).unwrap();
    println!("list_game, 300 KB of code in 1.9 MB: {} CU", env.last_cu);
    env.open(&ana, ONE, false).unwrap();
}

#[test]
fn a_program_padded_to_the_largest_account_still_refreshes_in_one_transaction() {
    let (mut env, ana, code) = listed_300k();
    env.extend_game(LATER_SLOT, MAX_ACCOUNT - HEADER - code.len());
    let anyone = stranger(&mut env);
    env.refresh_listing(&anyone).unwrap();
    println!(
        "refresh_listing, 300 KB of code in 10 MiB: {} CU",
        env.last_cu
    );
    env.open(&ana, ONE, false).unwrap();
}

#[test]
fn the_largest_program_listed_today_padded_to_the_largest_account_still_refreshes() {
    // 1,800,000 bytes of account data: the most `list_game` hashed at 4daa160f
    let code: Vec<u8> = (0..(OLD_CAP - HEADER) as u32)
        .map(|i| (i % 251) as u8 + 1)
        .collect();
    let (mut env, ana, code) = listed_with(code);
    env.extend_game(LATER_SLOT, MAX_ACCOUNT - HEADER - code.len());
    let anyone = stranger(&mut env);
    env.refresh_listing(&anyone).unwrap();
    println!(
        "refresh_listing, 1.8 MB of code in 10 MiB: {} CU",
        env.last_cu
    );
    env.open(&ana, ONE, false).unwrap();
}

#[test]
fn the_size_limit_is_1_800_000_executable_bytes_whatever_the_padding() {
    let limit = tesoro_core::registry::MAX_CODE_BYTES;
    assert_eq!(limit, OLD_CAP);
    let code = |len: usize| -> Vec<u8> { (0..len as u32).map(|i| (i % 251) as u8 + 1).collect() };
    // exactly at the limit: listed, and refreshed after padding to the largest account
    let (mut env, ana, at_limit) = listed_with(code(limit));
    env.extend_game(LATER_SLOT, MAX_ACCOUNT - HEADER - at_limit.len());
    let anyone = stranger(&mut env);
    env.refresh_listing(&anyone).unwrap();
    println!(
        "refresh_listing, {limit} code bytes in 10 MiB: {} CU",
        env.last_cu
    );
    env.open(&ana, ONE, false).unwrap();
    // one byte more: neither listed nor recorded, padded or not
    for zeros in [0, 100_000] {
        env.deploy_game(LATER_SLOT + 1, &code(limit + 1), zeros);
        let hash = code_hash(&env.svm, s(GAME));
        assert_eq!(
            code_of(env.list_game_as(LISTED_FOR_EVER, hash)),
            te(TesoroError::ProgramTooLarge)
        );
        assert_eq!(
            code_of(env.refresh_listing(&anyone)),
            te(TesoroError::ProgramTooLarge)
        );
    }
}

#[test]
fn refresh_listing_of_a_current_record_succeeds_without_hashing() {
    let (mut env, _, _) = listed_300k();
    let before = env.game();
    let anyone = stranger(&mut env);
    let i = env.refresh_listing_ix();
    // no raised compute limit: hashing 300 KB would not fit the default
    env.send(&[i], &anyone, &[]).unwrap();
    println!("refresh_listing, record current: {} CU", env.last_cu);
    assert!(env.last_cu < 20_000);
    let after = env.game();
    assert_eq!(
        (after.approved_slot, after.listing_epoch, after.listed_until),
        (
            before.approved_slot,
            before.listing_epoch,
            before.listed_until
        )
    );
}

#[test]
fn one_changed_byte_under_the_padding_is_a_new_build() {
    let (mut env, ana, mut code) = listed_300k();
    let approved = code_hash(&env.svm, s(GAME));
    code[150_000] ^= 1;
    env.deploy_game(LATER_SLOT, &code, 1_900_000 - HEADER - code.len());
    let anyone = stranger(&mut env);
    // the new build is recorded, and it is not the one the admin approved
    env.refresh_listing(&anyone).unwrap();
    assert_eq!(env.game().listed_until, 0);
    assert_eq!(
        code_of(env.open(&ana, ONE, false)),
        te(TesoroError::PublicNeedsListing)
    );
    assert_eq!(
        code_of(env.list_game_as(LISTED_FOR_EVER, approved)),
        te(TesoroError::CodeHashMismatch)
    );
}

#[test]
fn a_byte_after_the_padding_is_part_of_the_code() {
    let (mut env, ana, mut code) = listed_300k();
    let approved = code_hash(&env.svm, s(GAME));
    // the approved bytes, zeros, then one byte: only the upgrade authority can deploy this
    code.resize(400_000, 0);
    code.push(7);
    env.deploy_game(LATER_SLOT, &code, 1_000);
    let anyone = stranger(&mut env);
    env.refresh_listing(&anyone).unwrap();
    assert_eq!(env.game().listed_until, 0);
    assert_eq!(
        code_of(env.open(&ana, ONE, false)),
        te(TesoroError::PublicNeedsListing)
    );
    assert_eq!(
        code_of(env.list_game_as(LISTED_FOR_EVER, approved)),
        te(TesoroError::CodeHashMismatch)
    );
}

/// The custom error code of a transaction that must have failed.
fn code_of<T: std::fmt::Debug>(r: Result<T, litesvm::types::FailedTransactionMetadata>) -> u32 {
    code(r.unwrap_err())
}

/// The largest Game today (Vanguard, built beside this program): its real code, listed, extended
/// by a stranger with the loader's smallest step, then refreshed by anyone in one transaction.
#[test]
fn refresh_listing_of_the_largest_game_fits_one_transaction() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/deploy/vanguard.so"
    );
    let code = std::fs::read(path).expect("build the programs first (scripts/build-programs.sh)");
    let len = code.len();
    let (mut env, ana, _) = listed_with(code);
    for (zeros, slot) in [
        (10_240, LATER_SLOT),
        (MAX_ACCOUNT - HEADER - len - 10_240, LATER_SLOT + 1),
    ] {
        env.extend_game(slot, zeros);
        let anyone = stranger(&mut env);
        env.refresh_listing(&anyone).unwrap();
        println!(
            "refresh_listing, Vanguard ({len} code bytes) after {zeros} more zero bytes: {} CU",
            env.last_cu
        );
        assert!(env.last_cu < MAX_UNITS as u64);
        assert_eq!(env.game().approved_slot, slot);
    }
    env.open(&ana, ONE, false).unwrap();
}

#[test]
fn a_new_settle_authority_unlists_the_game_until_the_admin_approves_it() {
    let (mut env, ana, _) = listed_300k();
    let bob = env.player_with(20 * ONE);
    let hash = env.game().approved_hash;
    let control = env.game_ctl.insecure_clone();
    let accounts = || tesoro_core::accounts::ChangeGame {
        control: a(control.pubkey()),
        game_program: GAME,
        program_data: a(program_data_address(s(GAME))),
        game_record: game_record(GAME),
    };
    let other = Keypair::new();
    let propose = ix(
        accounts(),
        tesoro_core::instruction::ProposeGameChange {
            settle_authority: a(other.pubkey()),
        },
        vec![],
    );
    let apply = ix(
        accounts(),
        tesoro_core::instruction::ApplyGameChange {},
        vec![],
    );
    env.send(&[propose], &control, &[]).unwrap();
    env.open(&ana, ONE, false).unwrap();
    env.set_time(env.game().pending_at + tesoro_core::state::GAME_CHANGE_DELAY_SECS);
    env.open_tournament(2).unwrap();
    env.send(&[apply], &control, &[]).unwrap();
    assert_eq!(env.game().settle_authority, a(other.pubkey()));
    // The key that settles changed after the admin approved the Game: no public Match opens.
    assert_eq!(
        code_of(env.open(&bob, ONE, false)),
        te(TesoroError::PublicNeedsListing)
    );
    env.list_game_as(LISTED_FOR_EVER, hash).unwrap();
    env.open(&bob, ONE, false).unwrap();
}
