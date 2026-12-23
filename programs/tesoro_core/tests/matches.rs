//! Public and private Matches against the built program: every row of the result table, the
//! deadline boundary in both orders, TXP credited to the right Tournament.

mod common;

use anchor_lang::prelude::Pubkey as APk;
use common::*;
use litesvm::types::FailedTransactionMetadata;
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use tesoro_core::error::TesoroError;
use tesoro_core::ledger::lifecycle::{RunKind, Stage};
use tesoro_core::ledger::{CoreError, MATCH_TIMEOUT_SECS};
use tesoro_core::state::*;
use tesoro_core::{accounts, instruction, MatchResult};

fn stranger(env: &mut Env) -> Keypair {
    let k = Keypair::new();
    env.svm.airdrop(&k.pubkey(), 10 * SOL).unwrap();
    k
}

fn kind(env: &Env, m: APk) -> RunKind {
    let r: SettlementReceipt = env.load(receipt_pda(m));
    r.receipt.kind
}

#[test]
fn a_public_win_burns_both_entries_and_gives_the_winner_100_txp_per_gema() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.paired(&ana, &ben, FIVE, false);
    assert_eq!(env.match_state(m).inner.tournament, 1);
    env.settle(m, MatchResult::Joiner).unwrap();
    println!(
        "settle_match public win, new TXP record: {} CU, {} B",
        env.last_cu, env.last_size
    );
    assert_eq!(env.gemas(&ana), 15 * ONE);
    assert_eq!(env.gemas(&ben), 15 * ONE);
    let rec = env.txp(1, ben.account).expect("Ben's TXP record");
    assert_eq!((rec.n, rec.account, rec.txp), (1, ben.account, 500));
    assert_eq!(rec.payer, a(env.game_auth.pubkey()));
    let shard: TxpShard = env.load(shard_of(1, ben.account));
    assert_eq!((shard.records, shard.total_txp), (1, 500));
    assert!(env.txp(1, ana.account).is_none());
    let won = env.events::<MatchWon>();
    assert_eq!(won.len(), 1);
    assert_eq!((won[0].player, won[0].loser), (ben.account, ana.account));
    assert_eq!(
        (won[0].private, won[0].gemas, won[0].txp, won[0].tournament),
        (false, 0, 500, 1)
    );
    let closed = env.events::<MatchClosed>();
    assert_eq!((closed[0].kind, closed[0].winner), (0, 1));
    assert_eq!(kind(&env, m), RunKind::Win { winner: 1 });
    assert_eq!(env.account(&ana).open_matches, 0);

    // a second win in the same Tournament adds to the same record
    let m = env.paired(&ben, &ana, TEN, false);
    env.settle(m, MatchResult::Opener).unwrap();
    println!(
        "settle_match public win, existing TXP record: {} CU, {} B",
        env.last_cu, env.last_size
    );
    assert_eq!(env.txp(1, ben.account).unwrap().txp, 1_500);
    let shard: TxpShard = env.load(shard_of(1, ben.account));
    assert_eq!((shard.records, shard.total_txp), (1, 1_500));
}

#[test]
fn a_private_win_pays_the_winner_both_entries_and_no_txp() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.paired(&ana, &ben, TEN, true);
    env.settle(m, MatchResult::Opener).unwrap();
    assert_eq!(env.gemas(&ana), 30 * ONE);
    assert_eq!(env.gemas(&ben), 10 * ONE);
    assert!(env.txp(1, ana.account).is_none());
    let won = env.events::<MatchWon>();
    assert_eq!(
        (won[0].private, won[0].gemas, won[0].txp),
        (true, 2 * TEN, 0)
    );
}

#[test]
fn a_draw_or_no_show_gives_both_entries_back() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    for (result, k) in [
        (MatchResult::Draw, RunKind::Draw),
        (MatchResult::NoShow, RunKind::NoShow),
    ] {
        for private in [false, true] {
            let m = env.paired(&ana, &ben, FIVE, private);
            assert_eq!(env.gemas(&ana), 15 * ONE);
            env.settle(m, result).unwrap();
            assert_eq!((env.gemas(&ana), env.gemas(&ben)), (20 * ONE, 20 * ONE));
            assert_eq!(kind(&env, m), k);
            assert!(env.events::<MatchWon>().is_empty());
        }
    }
    assert!(env.txp(1, ana.account).is_none() && env.txp(1, ben.account).is_none());
}

#[test]
fn the_opener_may_cancel_only_before_a_join_and_the_game_may_refund_any_time() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.open(&ana, FIVE, false).unwrap();
    env.refund(&ana.kp, m).unwrap();
    assert_eq!(kind(&env, m), RunKind::Cancelled);
    assert_eq!(env.gemas(&ana), 20 * ONE);
    assert_eq!(
        code(env.join(&ben, m, FIVE, false).unwrap_err()),
        te(TesoroError::InvalidStage)
    );

    let m = env.paired(&ana, &ben, FIVE, false);
    assert_eq!(
        code(env.refund(&ana.kp, m).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    let auth = env.game_auth.insecure_clone();
    env.refund(&auth, m).unwrap();
    assert_eq!(kind(&env, m), RunKind::ByGame);
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (20 * ONE, 20 * ONE));
}

#[test]
fn before_the_deadline_the_settle_wins_over_an_outsider_refund() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let anyone = stranger(&mut env);
    let m = env.paired(&ana, &ben, FIVE, false);
    let deadline = env.match_state(m).inner.deadline;
    assert_eq!(deadline, T0 + MATCH_TIMEOUT_SECS);
    env.set_time(deadline - 1);
    // refund first: refused; then the settle lands
    assert_eq!(
        code(env.refund(&anyone, m).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    env.settle(m, MatchResult::Opener).unwrap();
    // and once settled, no refund at the deadline
    env.set_time(deadline);
    assert!(env.refund(&anyone, m).is_err());
    assert_eq!(kind(&env, m), RunKind::Win { winner: 0 });
}

#[test]
fn at_the_deadline_the_outsider_refund_wins_over_the_settle() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let anyone = stranger(&mut env);
    let m = env.paired(&ana, &ben, FIVE, false);
    let deadline = env.match_state(m).inner.deadline;
    env.set_time(deadline);
    // settle first: refused; then the refund lands
    assert_eq!(
        code(env.settle(m, MatchResult::Opener).unwrap_err()),
        te(TesoroError::Expired)
    );
    env.refund(&anyone, m).unwrap();
    assert_eq!(kind(&env, m), RunKind::Abandoned);
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (20 * ONE, 20 * ONE));
    assert!(env.settle(m, MatchResult::Opener).is_err());
    assert!(env.txp(1, ana.account).is_none());
}

#[test]
fn the_game_can_extend_the_deadline_only_within_the_matchs_lifetime() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.paired(&ana, &ben, FIVE, false);
    let abs = env.match_state(m).inner.deadline_abs;
    assert_eq!(abs, T0 + 7 * DAY);
    assert_eq!(
        code(env.extend(m, abs + 1).unwrap_err()),
        te(TesoroError::InvalidDeadline)
    );
    env.extend(m, T0 + 3 * HOUR).unwrap();
    env.set_time(T0 + 2 * HOUR);
    let anyone = stranger(&mut env);
    assert_eq!(
        code(env.refund(&anyone, m).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    env.settle(m, MatchResult::Draw).unwrap();
}

#[test]
fn txp_goes_to_the_pairing_tournament_until_its_seal_grace_then_to_the_current_one() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(50 * ONE), env.player_with(50 * ONE));
    let end = env.tournament(1).end;
    // three Matches paired in Tournament 1, played past its end
    let ms: Vec<APk> = (0..3).map(|_| env.paired(&ana, &ben, ONE, false)).collect();
    for &m in &ms {
        env.extend(m, end + 2 * HOUR).unwrap();
    }

    // inside the seal grace: Tournament 1 still takes the TXP
    env.set_time(end + HOUR - 1);
    env.settle(ms[0], MatchResult::Opener).unwrap();
    assert_eq!(env.txp(1, ana.account).unwrap().txp, 100);

    // after it, with no Tournament 2 open: refused
    env.set_time(end + HOUR);
    let e = env.settle_in(ms[1], MatchResult::Opener, 2).unwrap_err();
    assert_eq!(code(e), ce(CoreError::NoRunningTournament));

    // the caller puts open_tournament(2) in front: credited to Tournament 2
    let open = env.open_tournament_ix(2);
    let ms1 = ms[1];
    let rem = env.settle_remaining(ms1, Some(ana.account), 2);
    let settle = env.settle_ix(ms1, MatchResult::Opener, rem);
    let auth = env.game_auth.insecure_clone();
    let admin = env.admin.insecure_clone();
    env.send(&[open, settle], &auth, &[&admin]).unwrap();
    assert_eq!(env.txp(1, ana.account).unwrap().txp, 100);
    assert_eq!(env.txp(2, ana.account).unwrap().txp, 100);
    assert_eq!(env.events::<MatchWon>()[0].tournament, 2);

    // later settles of Tournament 1 Matches keep going to Tournament 2; naming Tournament 1 fails
    let e = env.settle_in(ms[2], MatchResult::Joiner, 1).unwrap_err();
    assert_eq!(code(e), te(TesoroError::MissingAccount));
    env.settle_in(ms[2], MatchResult::Joiner, 2).unwrap();
    assert_eq!(env.txp(2, ben.account).unwrap().txp, 100);
    let shard_total: u64 = [ana.account, ben.account]
        .iter()
        .map(|k| env.load::<TxpShard>(shard_of(2, *k)))
        .map(|s| s.total_txp)
        .sum::<u64>();
    let same_shard = shard_of(2, ana.account) == shard_of(2, ben.account);
    assert_eq!(shard_total, if same_shard { 400 } else { 200 });
}

#[test]
fn a_join_stores_the_latest_tournament() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    env.set_time(T0 + DAY - 600);
    let m = env.open(&ana, ONE, false).unwrap();
    env.set_time(T0 + DAY);
    env.open_tournament(2).unwrap();
    env.join(&ben, m, ONE, false).unwrap();
    assert_eq!(env.match_state(m).inner.tournament, 2);
    env.settle(m, MatchResult::Joiner).unwrap();
    assert_eq!(env.txp(2, ben.account).unwrap().txp, 100);
}

#[test]
fn a_public_match_needs_a_listed_game_and_a_tournament_a_private_one_neither() {
    let mut env = Env::bare();
    env.init_config(settings()).unwrap();
    env.register_game();
    let (ana, ben) = (env.person(), env.person());
    // the listing and the Tournament are checked before the entry is taken
    let e = env.open(&ana, ONE, false).unwrap_err();
    assert_eq!(code(e), te(TesoroError::PublicNeedsListing));
    env.list_game(LISTED_FOR_EVER);
    let e = env.open(&ana, ONE, false).unwrap_err();
    assert_eq!(code(e), te(TesoroError::NoTournament));
    env.open_tournament(1).unwrap();
    env.buy(&ana, 10 * ONE, PayWith::Usdc).unwrap();
    env.buy(&ben, 10 * ONE, PayWith::Usdc).unwrap();

    env.list_game(0);
    let e = env.open(&ana, ONE, false).unwrap_err();
    assert_eq!(code(e), te(TesoroError::PublicNeedsListing));
    let m = env.paired(&ana, &ben, ONE, true);
    env.settle(m, MatchResult::Opener).unwrap();
    assert_eq!(env.gemas(&ana), 11 * ONE);

    // a public Match opened while listed cannot be joined once the Game is unlisted
    env.list_game(LISTED_FOR_EVER);
    let m = env.open(&ana, ONE, false).unwrap();
    env.list_game(0);
    let e = env.join(&ben, m, ONE, false).unwrap_err();
    assert_eq!(code(e), te(TesoroError::PublicNeedsListing));
}

#[test]
fn a_join_on_other_terms_off_the_ladder_or_against_yourself_is_refused() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let e = env.open(&ana, 2 * ONE, false).unwrap_err();
    assert_eq!(code(e), te(TesoroError::InvalidEntry));
    let m = env.open(&ana, FIVE, false).unwrap();
    assert_eq!(
        code(env.join(&ben, m, ONE, false).unwrap_err()),
        te(TesoroError::TermsMismatch)
    );
    assert_eq!(
        code(env.join(&ben, m, FIVE, true).unwrap_err()),
        te(TesoroError::TermsMismatch)
    );
    assert_eq!(
        code(env.join(&ana, m, FIVE, false).unwrap_err()),
        te(TesoroError::SelfMatch)
    );
    let poor = env.person();
    assert_eq!(
        code(env.join(&poor, m, FIVE, false).unwrap_err()),
        te(TesoroError::NotEnoughGemas)
    );
    env.join(&ben, m, FIVE, false).unwrap();
}

#[test]
fn after_a_game_upgrade_only_a_refund_closes_the_match_and_anyone_may_ask_at_once() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let joined = env.paired(&ana, &ben, FIVE, false);
    let open = env.open(&ana, FIVE, false).unwrap();
    env.upgrade_game();
    let anyone = stranger(&mut env);
    // until the new code is recorded nothing is known: no settle, no join, no early refund
    assert_eq!(
        code(env.settle(joined, MatchResult::Opener).unwrap_err()),
        te(TesoroError::BuildNotRecorded)
    );
    assert_eq!(
        code(env.join(&ben, open, FIVE, false).unwrap_err()),
        te(TesoroError::BuildNotRecorded)
    );
    assert_eq!(
        code(env.refund(&anyone, joined).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    env.refresh_listing(&anyone).unwrap();
    assert_eq!(
        code(env.settle(joined, MatchResult::Opener).unwrap_err()),
        te(TesoroError::GameUpgraded)
    );
    assert_eq!(
        code(env.join(&ben, open, FIVE, false).unwrap_err()),
        te(TesoroError::GameUpgraded)
    );
    env.refund(&anyone, joined).unwrap();
    assert_eq!(kind(&env, joined), RunKind::GameUpgraded);
    env.refund(&anyone, open).unwrap();
    assert_eq!(kind(&env, open), RunKind::GameUpgraded);
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (20 * ONE, 20 * ONE));
    assert_eq!(env.game().listed_until, 0, "a new build is not listed");
}

#[test]
fn only_the_games_settle_authority_settles_and_txp_goes_only_to_the_winners_record() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.paired(&ana, &ben, FIVE, false);
    let rem = env.settle_remaining(m, Some(ana.account), 1);
    let mut i = env.settle_ix(m, MatchResult::Opener, rem);
    let fake = stranger(&mut env);
    i.accounts[0].pubkey = fake.pubkey();
    i.accounts[1].pubkey = fake.pubkey();
    assert_eq!(
        code(env.send(&[i], &fake, &[]).unwrap_err()),
        te(TesoroError::Unauthorized)
    );
    // Ben's record named for Ana's win: Ana's record is missing
    let rem = env.settle_remaining(m, Some(ben.account), 1);
    let i = env.settle_ix(m, MatchResult::Opener, rem);
    let auth = env.game_auth.insecure_clone();
    assert_eq!(
        code(env.send(&[i], &auth, &[]).unwrap_err()),
        te(TesoroError::MissingAccount)
    );
    env.settle(m, MatchResult::Opener).unwrap();
}

#[test]
fn the_entry_limit_counts_entries_and_is_released_only_by_refunds_that_unplay_them() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(50 * ONE), env.player_with(50 * ONE));
    env.set_entry_limit(&ana, 10 * ONE);
    let m = env.open(&ana, TEN, false).unwrap();
    let e = env.open(&ana, ONE, false).unwrap_err();
    assert_eq!(code(e), ce(CoreError::EntryLimitReached));
    env.refund(&ana.kp, m).unwrap();
    let m = env.open(&ana, TEN, false).unwrap();
    env.join(&ben, m, TEN, false).unwrap();
    env.settle(m, MatchResult::Draw).unwrap();
    // a draw was played: the limit stays used
    let e = env.open(&ana, ONE, false).unwrap_err();
    assert_eq!(code(e), ce(CoreError::EntryLimitReached));
}

#[test]
fn a_finished_match_and_an_old_receipt_close_back_to_their_payers() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.paired(&ana, &ben, FIVE, true);
    let anyone = stranger(&mut env);
    let close = |m: APk, payer: APk| {
        ix(
            accounts::CloseMatch {
                caller: a(anyone.pubkey()),
                match_state: m,
                payer,
            },
            instruction::CloseMatch {},
            vec![],
        )
    };
    let i = close(m, ana.key);
    assert_eq!(
        code(env.send(&[i], &anyone, &[]).unwrap_err()),
        te(TesoroError::InvalidStage)
    );
    env.settle(m, MatchResult::Draw).unwrap();
    assert_eq!(env.match_state(m).inner.stage(), Stage::Closed);
    let rent = env.lamports(m);
    let before = env.lamports(ana.key);
    let i = close(m, ana.key);
    env.send(&[i], &anyone, &[]).unwrap();
    assert_eq!(env.lamports(ana.key) - before, rent);
    assert!(!env.exists(m));

    let receipt = receipt_pda(m);
    let close_receipt = ix(
        accounts::CloseReceipt {
            caller: a(anyone.pubkey()),
            receipt,
            payer: a(env.game_auth.pubkey()),
        },
        instruction::CloseReceipt {},
        vec![],
    );
    let e = env
        .send(std::slice::from_ref(&close_receipt), &anyone, &[])
        .unwrap_err();
    assert_eq!(code(e), te(TesoroError::ReceiptTooYoung));
    env.set_time(T0 + 14 * DAY);
    env.send(&[close_receipt], &anyone, &[]).unwrap();
    assert!(!env.exists(receipt));
}

#[test]
fn an_account_holds_at_most_eight_open_matches() {
    let mut env = Env::new();
    let ana = env.player_with(20 * ONE);
    for _ in 0..MAX_OPEN_MATCHES {
        env.open(&ana, ONE, true).unwrap();
    }
    let e = env.open(&ana, ONE, true).unwrap_err();
    assert_eq!(code(e), te(TesoroError::TooManyOpenMatches));
}

// ---- the Game's build: an extension is not an upgrade (audit CORE-01) ----

/// A later deploy slot for the forged Game.
const LATER_SLOT: u64 = GAME_SLOT + 50;
/// The fewest bytes the loader's `ExtendProgram` appends.
const EXTEND_BYTES: usize = 10_240;

#[test]
fn a_program_extension_does_not_let_an_outsider_refund_a_live_match() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.paired(&ana, &ben, FIVE, false);
    let open = env.open(&ana, FIVE, false).unwrap();
    // any wallet may extend the Game: its deploy slot moves, its code does not
    env.extend_game(LATER_SLOT, EXTEND_BYTES);
    let anyone = stranger(&mut env);
    for target in [m, open] {
        assert_eq!(
            code(env.refund(&anyone, target).unwrap_err()),
            te(TesoroError::NotExpired),
            "a moved deploy slot is no proof that the code changed"
        );
    }
    assert_eq!(env.match_state(m).inner.stage(), Stage::Active);
    // once anyone has shown that the code is the approved code, it is the same build
    env.refresh_listing(&anyone).unwrap();
    assert_eq!(
        code(env.refund(&anyone, m).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    env.join(&ben, open, FIVE, false).unwrap();
    env.settle(m, MatchResult::Opener).unwrap();
    assert_eq!(kind(&env, m), RunKind::Win { winner: 0 });
    assert_eq!(env.txp(1, ana.account).expect("Ana's TXP").txp, 500);
}

#[test]
fn refresh_and_settle_in_one_transaction_pay_the_winner_after_an_extension() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.paired(&ana, &ben, FIVE, true);
    env.extend_game(LATER_SLOT, EXTEND_BYTES);
    let rem = env.settle_remaining(m, None, 1);
    let settle = env.settle_ix(m, MatchResult::Joiner, rem);
    let refresh = env.refresh_listing_ix();
    let auth = env.game_auth.insecure_clone();
    env.send(&[compute_units(MAX_UNITS), refresh, settle], &auth, &[])
        .unwrap();
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (15 * ONE, 25 * ONE));
}

#[test]
fn a_settle_bundled_with_the_refresh_of_a_changed_build_fails_whole_and_records_nothing() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.paired(&ana, &ben, FIVE, false);
    let before = env.game();
    env.upgrade_game();
    let rem = env.settle_remaining(m, Some(ana.account), 1);
    let settle = env.settle_ix(m, MatchResult::Opener, rem);
    let refresh = env.refresh_listing_ix();
    let auth = env.game_auth.insecure_clone();
    // the refresh records the new build, the settle is refused for it, and the whole transaction
    // (the record included) is rolled back
    let e = env
        .send(&[compute_units(MAX_UNITS), refresh, settle], &auth, &[])
        .unwrap_err();
    assert_eq!(code(e), te(TesoroError::GameUpgraded));
    let after = env.game();
    assert_eq!(
        (
            after.approved_slot,
            after.approved_hash,
            after.listing_epoch
        ),
        (
            before.approved_slot,
            before.approved_hash,
            before.listing_epoch
        )
    );
    assert_eq!(after.listed_until, before.listed_until);
    // sent on its own, the refresh stays, and the refund it allows follows
    let anyone = stranger(&mut env);
    env.refresh_listing(&anyone).unwrap();
    let recorded = env.game();
    assert_eq!(recorded.approved_slot, LATER_SLOT);
    assert_eq!(recorded.listing_epoch, before.listing_epoch + 1);
    assert_ne!(recorded.approved_hash, before.approved_hash);
    assert_eq!(recorded.listed_until, 0);
    env.refund(&anyone, m).unwrap();
    assert_eq!(kind(&env, m), RunKind::GameUpgraded);
}

#[test]
fn two_senders_of_the_same_refresh_do_not_fail_each_other() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.paired(&ana, &ben, FIVE, false);
    env.extend_game(LATER_SLOT, EXTEND_BYTES);
    let keeper = stranger(&mut env);
    env.refresh_listing(&keeper).unwrap();
    let recorded = env.game();
    // the page built its refresh and settle before the keeper's refresh landed
    let rem = env.settle_remaining(m, Some(ana.account), 1);
    let settle = env.settle_ix(m, MatchResult::Opener, rem);
    let refresh = env.refresh_listing_ix();
    let auth = env.game_auth.insecure_clone();
    env.send(&[refresh, settle], &auth, &[]).unwrap();
    println!(
        "refresh_listing of a current record + settle: {} CU",
        env.last_cu
    );
    let after = env.game();
    assert_eq!(
        (after.approved_slot, after.listing_epoch, after.listed_until),
        (
            recorded.approved_slot,
            recorded.listing_epoch,
            recorded.listed_until
        )
    );
    assert_eq!(env.txp(1, ana.account).expect("Ana's TXP").txp, 500);
}

#[test]
fn the_refunds_that_need_no_build_work_while_the_program_cannot_be_hashed() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(30 * ONE), env.player_with(20 * ONE));
    let cancelled = env.open(&ana, FIVE, true).unwrap();
    let by_game = env.paired(&ana, &ben, FIVE, false);
    let expired = env.paired(&ana, &ben, FIVE, false);
    let away = env.open(&ana, FIVE, false).unwrap();
    // more executable bytes than core hashes: `refresh_listing` cannot succeed
    let big = vec![7u8; tesoro_core::registry::MAX_CODE_BYTES + 1];
    env.deploy_game(LATER_SLOT, &big, 0);
    let anyone = stranger(&mut env);
    assert_eq!(
        code(env.refresh_listing(&anyone).unwrap_err()),
        te(TesoroError::ProgramTooLarge)
    );
    assert_eq!(
        code(env.settle(expired, MatchResult::Opener).unwrap_err()),
        te(TesoroError::BuildNotRecorded)
    );
    // the opener's cancel, the Game's refund, the away refund and the deadline refund
    env.refund(&ana.kp, cancelled).unwrap();
    assert_eq!(kind(&env, cancelled), RunKind::Cancelled);
    let auth = env.game_auth.insecure_clone();
    env.refund(&auth, by_game).unwrap();
    assert_eq!(kind(&env, by_game), RunKind::ByGame);
    env.set_break(&ana, 1);
    let mut i = env.refund_ix(a(anyone.pubkey()), a(anyone.pubkey()), away);
    i.accounts.push(w(ana.protections()));
    env.send(&[i], &anyone, &[]).unwrap();
    assert_eq!(kind(&env, away), RunKind::Cancelled);
    assert_eq!(
        code(env.refund(&anyone, expired).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    env.set_time(env.match_state(expired).inner.deadline);
    env.refund(&anyone, expired).unwrap();
    assert_eq!(kind(&env, expired), RunKind::Abandoned);
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (30 * ONE, 20 * ONE));
}

#[test]
fn a_match_opens_only_on_a_recorded_build() {
    let mut env = Env::bare();
    env.init_config(settings()).unwrap();
    env.register_game();
    env.open_tournament(1).unwrap();
    let (ana, ben) = (env.player_with(10 * ONE), env.player_with(10 * ONE));
    // registered, never hashed: no build is recorded
    assert_eq!(
        code(env.open(&ana, ONE, true).unwrap_err()),
        te(TesoroError::BuildNotRecorded)
    );
    let anyone = stranger(&mut env);
    env.refresh_listing(&anyone).unwrap();
    let m = env.open(&ana, ONE, true).unwrap();
    // after an extension the record is behind again: no open and no join until it is refreshed
    env.extend_game(LATER_SLOT, EXTEND_BYTES);
    assert_eq!(
        code(env.open(&ana, ONE, true).unwrap_err()),
        te(TesoroError::BuildNotRecorded)
    );
    assert_eq!(
        code(env.join(&ben, m, ONE, true).unwrap_err()),
        te(TesoroError::BuildNotRecorded)
    );
    assert_eq!(env.gemas(&ana), 9 * ONE);
    env.refresh_listing(&anyone).unwrap();
    env.join(&ben, m, ONE, true).unwrap();
    env.open(&ana, ONE, true).unwrap();
}

#[test]
fn a_private_match_on_a_game_nobody_listed_survives_a_program_extension() {
    let mut env = Env::bare();
    env.init_config(settings()).unwrap();
    env.register_game();
    env.open_tournament(1).unwrap();
    let (ana, ben) = (env.player_with(10 * ONE), env.player_with(10 * ONE));
    let anyone = stranger(&mut env);
    // anyone records the build of a registered Game; no listing is needed for that
    env.refresh_listing(&anyone).unwrap();
    assert_eq!(env.game().listed_until, 0);
    let m = env.paired(&ana, &ben, ONE, true);
    env.extend_game(LATER_SLOT, EXTEND_BYTES);
    assert_eq!(
        code(env.refund(&anyone, m).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    env.refresh_listing(&anyone).unwrap();
    env.settle(m, MatchResult::Opener).unwrap();
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (11 * ONE, 9 * ONE));
}

// ---- a Challenge for one chosen opponent (audit CORE-04) ----

#[test]
fn a_challenge_that_names_an_opponent_is_joined_only_by_that_account() {
    let mut env = Env::new();
    let (ana, ben, eve) = (
        env.player_with(20 * ONE),
        env.player_with(20 * ONE),
        env.player_with(20 * ONE),
    );
    let m = env.open_for(&ana, FIVE, ben.account).unwrap();
    assert_eq!(env.match_state(m).opponent, Some(ben.account));
    assert_eq!(
        code(env.join(&eve, m, FIVE, true).unwrap_err()),
        te(TesoroError::NotYourChallenge),
        "a stranger took the place of the opponent Ana chose"
    );
    assert_eq!(env.match_state(m).inner.stage(), Stage::Open);
    assert_eq!(env.gemas(&eve), 20 * ONE);
    env.join(&ben, m, FIVE, true).unwrap();
    env.settle(m, MatchResult::Joiner).unwrap();
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (15 * ONE, 25 * ONE));
    // the largest Match there is (named opponent, joined, won) fits its account and closes
    let acct = env.svm.get_account(&s(m)).expect("match account");
    assert_eq!(acct.data.len(), MatchState::SPACE);
    assert_eq!(env.match_state(m).opponent, Some(ben.account));
    let i = ix(
        accounts::CloseMatch {
            caller: eve.key,
            match_state: m,
            payer: ana.key,
        },
        instruction::CloseMatch {},
        vec![],
    );
    env.send(&[i], &eve.kp, &[]).unwrap();
    assert!(!env.exists(m));
}

#[test]
fn a_named_opponent_may_create_their_account_after_the_challenge_was_opened() {
    let mut env = Env::new();
    let ana = env.player_with(20 * ONE);
    // Ben's Account address is known before it exists: it derives from his wallet
    let wallet = Keypair::new();
    let ben_account = account_pda(&a(wallet.pubkey()));
    let m = env.open_for(&ana, ONE, ben_account).unwrap();
    let ben = env.person_of(wallet);
    assert_eq!(ben.account, ben_account);
    env.buy(&ben, 5 * ONE, PayWith::Usdc).unwrap();
    env.join(&ben, m, ONE, true).unwrap();
    assert_eq!(env.match_state(m).inner.stage(), Stage::Active);
}

#[test]
fn a_named_challenge_nobody_joined_gives_the_entry_back_by_cancel_and_at_the_deadline() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let cancelled = env.open_for(&ana, FIVE, ben.account).unwrap();
    let expired = env.open_for(&ana, TEN, ben.account).unwrap();
    assert_eq!(env.gemas(&ana), 5 * ONE);
    env.refund(&ana.kp, cancelled).unwrap();
    assert_eq!(kind(&env, cancelled), RunKind::Cancelled);
    assert_eq!(env.gemas(&ana), 10 * ONE);
    let anyone = stranger(&mut env);
    env.set_time(env.match_state(expired).inner.deadline);
    assert_eq!(
        code(env.join(&ben, expired, TEN, true).unwrap_err()),
        te(TesoroError::Expired)
    );
    env.refund(&anyone, expired).unwrap();
    assert_eq!(kind(&env, expired), RunKind::Abandoned);
    assert_eq!(env.gemas(&ana), 20 * ONE);
    assert_eq!(env.account(&ana).open_matches, 0);
}

#[test]
fn a_challenge_that_names_nobody_stays_an_open_link() {
    let mut env = Env::new();
    let (ana, eve) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.open(&ana, FIVE, true).unwrap();
    env.join(&eve, m, FIVE, true).unwrap();
    assert_eq!(env.match_state(m).inner.stage(), Stage::Active);
}

#[test]
fn only_a_private_match_names_an_opponent_and_never_its_own_opener() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let (i, _) = env.open_for_ix(&ana, FIVE, false, Some(ben.account));
    assert_eq!(
        code(env.send(&[i], &ana.kp, &[]).unwrap_err()),
        te(TesoroError::OpponentNeedsPrivate),
        "a public Match is for the Queue: it names nobody"
    );
    assert_eq!(
        code(env.open_for(&ana, FIVE, ana.account).unwrap_err()),
        te(TesoroError::SelfMatch),
        "a Challenge to yourself can never be joined"
    );
    assert_eq!(env.gemas(&ana), 20 * ONE);
}

// ---- an opener on a Break or Self-Excluded (audit CORE-05) ----

#[test]
fn nobody_joins_an_open_match_whose_opener_is_on_a_break_or_self_excluded() {
    for self_excluded in [false, true] {
        let mut env = Env::new();
        let (ana, cal, ben) = (
            env.player_with(20 * ONE),
            env.player_with(20 * ONE),
            env.player_with(20 * ONE),
        );
        let hers = env.open(&ana, FIVE, false).unwrap();
        let his = env.open(&cal, FIVE, false).unwrap();
        if self_excluded {
            env.set_self_exclusion(&ana, 6);
        } else {
            env.set_break(&ana, 1);
        }
        // the same join of an opener who is not away goes through
        env.join(&ben, his, FIVE, false).unwrap();
        assert_eq!(
            code(env.join(&ben, hers, FIVE, false).unwrap_err()),
            te(TesoroError::OpenerAway),
            "Ben joined a Match whose opener is away (self-excluded: {self_excluded})"
        );
        assert_eq!(env.match_state(hers).inner.stage(), Stage::Open);
        assert_eq!(env.gemas(&ben), 15 * ONE);
        // another Account's Protections in the opener's place is refused
        let mut i = env.join_ix(&ben, hers, FIVE, false);
        i.accounts.last_mut().unwrap().pubkey = s(cal.protections());
        assert_eq!(
            code(env.send(&[i], &ben.kp, &[]).unwrap_err()),
            anchor(anchor_lang::error::ErrorCode::ConstraintSeeds)
        );
    }
}

#[test]
fn a_break_that_ended_no_longer_stops_a_join() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    env.set_break(&ana, 1);
    env.set_time(T0 + DAY);
    let m = env.open(&ana, FIVE, false).unwrap();
    env.join(&ben, m, FIVE, false).unwrap();
}

#[test]
fn the_away_refund_gives_the_entry_back_to_the_entry_limit() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(50 * ONE), env.player_with(50 * ONE));
    env.set_entry_limit(&ana, 10 * ONE);
    let m = env.open(&ana, TEN, false).unwrap();
    assert_ne!(env.match_state(m).inner.a.limit_from, 0);
    let used = |env: &Env| -> u64 {
        let p: ProtectionsState = env.load(ana.protections());
        p.inner.entry_limit.used(env.now())
    };
    assert_eq!(used(&env), 10 * ONE);
    env.set_break(&ana, 1);
    let anyone = stranger(&mut env);
    // `refund_ix` already carries Ana's Protections: her entry counted against her limit
    env.refund(&anyone, m).unwrap();
    assert_eq!(kind(&env, m), RunKind::Cancelled);
    assert_eq!(env.gemas(&ana), 50 * ONE);
    assert_eq!(used(&env), 0);
    // once the Break is over the whole limit is hers again
    env.set_time(T0 + DAY);
    let m = env.open(&ana, TEN, false).unwrap();
    env.join(&ben, m, TEN, false).unwrap();
}

#[test]
fn the_away_refund_needs_no_recorded_build() {
    let mut env = Env::new();
    let ana = env.player_with(20 * ONE);
    let m = env.open(&ana, FIVE, false).unwrap();
    env.set_break(&ana, 1);
    env.extend_game(LATER_SLOT, EXTEND_BYTES);
    let anyone = stranger(&mut env);
    let mut i = env.refund_ix(a(anyone.pubkey()), a(anyone.pubkey()), m);
    i.accounts.push(w(ana.protections()));
    env.send(&[i], &anyone, &[]).unwrap();
    assert_eq!(kind(&env, m), RunKind::Cancelled);
    assert_eq!(env.gemas(&ana), 20 * ONE);
}

#[test]
fn anyone_refunds_an_open_match_whose_opener_is_away_and_a_paired_one_plays_out() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let live = env.paired(&ana, &ben, FIVE, false);
    let open = env.open(&ana, FIVE, false).unwrap();
    let anyone = stranger(&mut env);
    let with_protections = |env: &Env, m: APk| {
        let mut i = env.refund_ix(a(anyone.pubkey()), a(anyone.pubkey()), m);
        i.accounts.push(w(ana.protections()));
        i
    };
    env.set_entry_limit(&ana, 0);
    let i = with_protections(&env, open);
    assert_eq!(
        code(env.send(&[i], &anyone, &[]).unwrap_err()),
        te(TesoroError::NotExpired),
        "Protections that say nothing about a Break change nothing"
    );
    env.set_break(&ana, 1);
    // without the opener's Protections nothing shows that she is away
    assert_eq!(
        code(env.refund(&anyone, open).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    let i = with_protections(&env, open);
    env.send(&[i], &anyone, &[]).unwrap();
    assert_eq!(kind(&env, open), RunKind::Cancelled);
    assert_eq!(env.gemas(&ana), 15 * ONE);
    assert_eq!(env.account(&ana).open_matches, 1);
    // a paired Match plays out
    let i = with_protections(&env, live);
    assert_eq!(
        code(env.send(&[i], &anyone, &[]).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    env.settle(live, MatchResult::Joiner).unwrap();
    assert_eq!(env.txp(1, ben.account).expect("Ben's TXP").txp, 500);
}

/// The account of a Match opened before `opponent` was added: 358 bytes, 33 fewer than today.
const LEGACY_MATCH_BYTES: usize = 358;

fn shrink_to_legacy(env: &mut Env, m: APk) {
    let mut account = env.svm.get_account(&s(m)).expect("match account");
    assert!(account.data[LEGACY_MATCH_BYTES..].iter().all(|b| *b == 0));
    account.data.truncate(LEGACY_MATCH_BYTES);
    env.svm.set_account(s(m), account).unwrap();
}

fn close(env: &mut Env, by: &Person, m: APk, payer: APk) -> Result<(), FailedTransactionMetadata> {
    let i = ix(
        accounts::CloseMatch {
            caller: by.key,
            match_state: m,
            payer,
        },
        instruction::CloseMatch {},
        vec![],
    );
    env.send(&[i], &by.kp, &[])
}

#[test]
fn an_open_match_of_the_old_size_is_still_cancelled_and_closed() {
    let mut env = Env::new();
    let ana = env.player_with(20 * ONE);
    let m = env.open(&ana, FIVE, true).unwrap();
    shrink_to_legacy(&mut env, m);
    assert_eq!(env.match_state(m).opponent, None);
    env.refund(&ana.kp, m).unwrap();
    assert_eq!(kind(&env, m), RunKind::Cancelled);
    assert_eq!(env.gemas(&ana), 20 * ONE);
    close(&mut env, &ana, m, ana.key).unwrap();
    assert!(!env.exists(m));
}

/// Why no Match of the old size may be left at the upgrade: a win is one byte too long for it.
#[test]
fn a_joined_match_of_the_old_size_cannot_record_a_win_and_refunds_at_its_deadline() {
    let mut env = Env::new();
    let (ana, ben) = (env.player_with(20 * ONE), env.player_with(20 * ONE));
    let m = env.open(&ana, FIVE, true).unwrap();
    shrink_to_legacy(&mut env, m);
    env.join(&ben, m, FIVE, true).unwrap();
    let refused = env.settle(m, MatchResult::Joiner).unwrap_err();
    println!("settle of a 358-byte Match: {:?}", refused.err);
    assert_eq!(env.match_state(m).inner.stage(), Stage::Active);
    let deadline = env.match_state(m).inner.deadline;
    env.set_time(deadline);
    env.refund(&ben.kp, m).unwrap();
    assert_eq!(kind(&env, m), RunKind::Abandoned);
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (20 * ONE, 20 * ONE));
    assert_eq!(
        env.svm.get_account(&s(m)).unwrap().data.len(),
        LEGACY_MATCH_BYTES
    );
    close(&mut env, &ben, m, ana.key).unwrap();
    assert!(!env.exists(m));
}
