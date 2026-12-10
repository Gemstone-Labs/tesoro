//! Public and private Matches against the built program: every row of the result table, the
//! deadline boundary in both orders, TXP credited to the right Tournament.

mod common;

use anchor_lang::prelude::Pubkey as APk;
use common::*;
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
    assert_eq!(
        code(env.settle(joined, MatchResult::Opener).unwrap_err()),
        te(TesoroError::GameUpgraded)
    );
    assert_eq!(
        code(env.join(&ben, open, FIVE, false).unwrap_err()),
        te(TesoroError::GameUpgraded)
    );
    let anyone = stranger(&mut env);
    env.refund(&anyone, joined).unwrap();
    assert_eq!(kind(&env, joined), RunKind::GameUpgraded);
    env.refund(&anyone, open).unwrap();
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (20 * ONE, 20 * ONE));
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
