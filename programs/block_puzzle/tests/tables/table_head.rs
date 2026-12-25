//! `play` and `play_hidden` read a table through its head: the fields before the ring. These
//! tests hold what that must not change: which table bytes `play` writes, that neither reads the
//! run logs, and the error a table that is not this program's table is refused with.

use super::*;
use anchor_lang::error::ErrorCode;
use std::ops::Range;

fn raw_table(env: &Env) -> Account {
    env.svm.get_account(&s(env.table)).expect("table exists")
}

fn put_raw(env: &mut Env, key: APk, account: Account) {
    env.svm.set_account(s(key), account).expect("set account");
}

/// The account bytes a change to a blank table touches, first to last.
fn span_of(change: impl FnOnce(&mut Table)) -> Range<usize> {
    let blank = bytes_of(&Table::new(0, 0, 0));
    let mut changed = Table::new(0, 0, 0);
    change(&mut changed);
    let changed = bytes_of(&changed);
    assert_eq!(blank.len(), changed.len());
    let differs = |i: &usize| blank[*i] != changed[*i];
    let first = (0..blank.len()).find(differs).expect("a change");
    let last = (0..blank.len()).rfind(differs).expect("a change");
    first..last + 1
}

fn shown_score_bytes(seat: usize) -> Range<usize> {
    let all = span_of(|t| t.shown_score = [u32::MAX; 2]);
    assert_eq!(all.len(), 8);
    all.start + 4 * seat..all.start + 4 * seat + 4
}

fn shown_moves_bytes(seat: usize) -> Range<usize> {
    let all = span_of(|t| t.shown_moves = [u16::MAX; 2]);
    assert_eq!(all.len(), 4);
    all.start + 2 * seat..all.start + 2 * seat + 2
}

/// Where the run logs sit in the account, length prefix included.
fn logs_bytes() -> Range<usize> {
    let first = span_of(|t| t.logs[0].engine_version = 0xff).start;
    let last = span_of(|t| t.logs[RING_SLOTS - 1].offsets = [0xff; 480]).end;
    first - 4..last
}
const RING_SLOTS: usize = 8;

/// A begun Match on a table whose ring and logs hold earlier results, so a lost byte shows.
fn begun_on_a_used_table() -> Env {
    let mut env = begun();
    env.patch_table(|t| {
        for (i, log) in t.logs.iter_mut().enumerate() {
            let mark = 0x11 * (i as u8 + 1);
            log.engine_version = mark;
            log.seed = u64::from(mark) << 32 | 0xdead;
            log.seed_hash = [mark; 32];
            log.moves = [mark; 240];
            log.offsets = [mark ^ 0xff; 480];
        }
        t.commit.tries = 3;
        t.commit.last_at = 0x0102_0304_0506;
    });
    env
}

#[test]
fn play_writes_the_acting_seats_shown_score_and_move_count_and_no_other_table_byte() {
    let mut env = begun_on_a_used_table();
    let start = env.table().start_slot;
    env.set_slot(start + SPS);
    for seat in [0usize, 1] {
        let before = raw_table(&env);
        env.play(seat, 4).expect("play");
        let after = raw_table(&env);
        let board = env.board(seat);
        assert!(board.score > 0 && board.moves == 4);
        let (score, moves) = (shown_score_bytes(seat), shown_moves_bytes(seat));
        assert_eq!(after.data[score.clone()], board.score.to_le_bytes());
        assert_eq!(after.data[moves.clone()], board.moves.to_le_bytes());
        assert_eq!(before.data.len(), after.data.len());
        let written: Vec<usize> = (0..before.data.len())
            .filter(|i| before.data[*i] != after.data[*i])
            .collect();
        assert!(!written.is_empty());
        for i in written {
            assert!(
                score.contains(&i) || moves.contains(&i),
                "seat {seat} play wrote table byte {i}"
            );
        }
        assert_eq!(before.lamports, after.lamports);
        assert_eq!(before.owner, after.owner);
    }
    let t = env.table();
    assert_eq!(t.shown_moves, [4, 4]);
    assert_eq!(t.logs[7].seed_hash, [0x88; 32]);
}

#[test]
fn play_and_the_hidden_beat_never_decode_the_run_logs() {
    let mut env = begun_on_a_used_table();
    let (start, freeze) = (
        env.table().start_slot,
        env.table().freeze_slot().expect("freeze"),
    );
    let binding = env.binding();
    // A log count no decoder accepts: whoever reads the logs fails on it.
    let logs = logs_bytes();
    let mut account = raw_table(&env);
    account.data[logs.start..logs.start + 4].copy_from_slice(&u32::MAX.to_le_bytes());
    let table = env.table;
    put_raw(&mut env, table, account.clone());

    env.set_slot(start + SPS);
    let moves = env.moves(0, 4);
    env.play_with(0, binding, 0, moves, false)
        .expect("play without the logs");
    let after_play = raw_table(&env);
    assert_eq!(account.data[logs.clone()], after_play.data[logs.clone()]);
    assert_eq!(
        after_play.data[shown_moves_bytes(0)],
        4u16.to_le_bytes(),
        "the public play still shows the count"
    );

    env.set_slot(freeze);
    let moves = env.moves(0, 4);
    env.play_with(0, binding, 4, moves, true)
        .expect("hidden beat without the logs");
    assert_eq!(env.board(0).moves, 8);
    assert_eq!(after_play.data, raw_table(&env).data);
}

/// `play` and the hidden beat for seat 0, naming `table` as the table.
fn both_plays(env: &Env, table: APk) -> [Instruction; 2] {
    let (_, player) = env.person_of(0);
    let binding = env.binding();
    let board = board_addr(env.table, 0);
    let moves = env.moves(0, 2);
    [
        ix(
            block_puzzle::ID,
            block_puzzle::accounts::Play {
                player,
                table,
                board,
            },
            block_puzzle::instruction::Play {
                binding,
                pass: PASS,
                expected_count: 0,
                moves: moves.clone(),
            },
            vec![],
        ),
        ix(
            block_puzzle::ID,
            block_puzzle::accounts::PlayHidden {
                player,
                table,
                board,
            },
            hidden_args(binding, PASS, 0, 0, &moves),
            vec![],
        ),
    ]
}

/// Both plays against a table account changed by `tamper` are refused with `code`.
fn plays_refuse(what: &str, code: ErrorCode, tamper: impl FnOnce(&mut Account)) {
    let mut env = begun();
    let start = env.table().start_slot;
    env.set_slot(start + SPS);
    let (kp, _) = env.person_of(0);
    let ixs = both_plays(&env, env.table);
    let mut account = raw_table(&env);
    tamper(&mut account);
    let table = env.table;
    put_raw(&mut env, table, account);
    for (name, ixn) in ["play", "play_hidden"].into_iter().zip(ixs) {
        let err = env.send(&[ixn], &kp, &[]).unwrap_err();
        assert_eq!(custom_code(&err), code as u32, "{name}: {what}");
    }
}

#[test]
fn a_play_on_an_account_that_is_not_this_programs_table_is_refused_as_anchor_refuses_it() {
    plays_refuse(
        "owned by another program",
        ErrorCode::AccountOwnedByWrongProgram,
        |acct| acct.owner = s(tesoro_core::ID),
    );
    plays_refuse(
        "another account type",
        ErrorCode::AccountDiscriminatorMismatch,
        |acct| acct.data[0] ^= 0xff,
    );
    plays_refuse(
        "a Board's bytes where the table should be",
        ErrorCode::AccountDiscriminatorMismatch,
        |acct| {
            let mut board = Vec::new();
            Board::blank(0, APk::default(), 0)
                .try_serialize(&mut board)
                .expect("board");
            acct.data = board;
        },
    );
    plays_refuse(
        "shorter than a discriminator",
        ErrorCode::AccountDiscriminatorNotFound,
        |acct| acct.data.truncate(7),
    );
    plays_refuse(
        "cut off inside the head",
        ErrorCode::AccountDidNotDeserialize,
        |acct| acct.data.truncate(100),
    );
    plays_refuse(
        "a stored bump that is not the address's",
        ErrorCode::ConstraintSeeds,
        |acct| acct.data[8] ^= 1,
    );
    plays_refuse(
        "another table's generation and index",
        ErrorCode::ConstraintSeeds,
        |acct| acct.data[11] ^= 1,
    );
}

#[test]
fn a_play_on_table_bytes_at_another_address_is_refused() {
    let mut env = begun();
    let start = env.table().start_slot;
    env.set_slot(start + SPS);
    let (kp, _) = env.person_of(0);
    // The real table's bytes, owned by the program, at an address that is not the table's.
    let copy = a(Keypair::new().pubkey());
    let account = raw_table(&env);
    put_raw(&mut env, copy, account);
    for ixn in both_plays(&env, copy) {
        let err = env.send(&[ixn], &kp, &[]).unwrap_err();
        assert_eq!(custom_code(&err), ErrorCode::ConstraintSeeds as u32);
    }
    // An address nobody created.
    let nowhere = a(Keypair::new().pubkey());
    for ixn in both_plays(&env, nowhere) {
        let err = env.send(&[ixn], &kp, &[]).unwrap_err();
        assert_eq!(custom_code(&err), ErrorCode::AccountNotInitialized as u32);
    }
}
