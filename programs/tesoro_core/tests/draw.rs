//! The Tournament draw against the real program: sealing, review, the frozen prize money under
//! the Payout cap, the VRF answer, big prizes in order, claims after the ID check, small prizes
//! pushed to wallets, rollover and closing. Expected amounts are worked out by hand in comments.

mod common;

use anchor_lang::prelude::Pubkey as APk;
use common::draw::*;
use common::*;
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use tesoro_core::error::TesoroError;
use tesoro_core::ledger::USDO;
use tesoro_core::state::*;

const ANA_TXP: u64 = 1_500;
const CAT_TXP: u64 = 1_000;
const RANDOMNESS: [u8; 32] = [7; 32];

struct Four {
    env: Env,
    ana: Person,
    ben: Person,
    cat: Person,
    dan: Person,
}

impl Four {
    fn holders(&self) -> [APk; 2] {
        [self.ana.account, self.cat.account]
    }
}

/// Ana, Ben, Cat and Dan each buy $20 of Gemas (the Pool gets 4 x 17 = 68 USDO). Ana beats Ben
/// and Cat beats Dan at $10, then Ana beats Cat at $5: Ana 1,500 TXP, Cat 1,000.
fn four() -> Four {
    four_with(BackupVrf::None)
}

fn four_with(backup: BackupVrf) -> Four {
    let mut env = Env::with_settings_and_backup(draw_settings(), backup);
    let [ana, ben, cat, dan] = std::array::from_fn(|_| env.player_with(20 * ONE));
    env.public_win(&ana, &ben, TEN);
    env.public_win(&cat, &dan, TEN);
    env.public_win(&ana, &cat, FIVE);
    Four {
        env,
        ana,
        ben,
        cat,
        dan,
    }
}

/// Sealed (Ana first), review over.
fn sealed() -> Four {
    sealed_with(BackupVrf::None)
}

fn sealed_with(backup: BackupVrf) -> Four {
    let mut f = four_with(backup);
    let holders = f.holders();
    f.env.seal_all(1, &holders);
    let review_end = f.env.tournament(1).review_until();
    f.env.set_time(review_end);
    f
}

/// Drawn with `randomness`.
fn drawn_with(randomness: [u8; 32]) -> Four {
    let mut f = sealed();
    f.env.draw(1, randomness);
    f
}

/// A randomness whose prize points satisfy `pred` (given the owner of each prize number's point).
fn randomness_where(
    total: u64,
    owner_of: impl Fn(u64) -> usize,
    pred: impl Fn(&dyn Fn(u32) -> usize) -> bool,
) -> [u8; 32] {
    (0u32..10_000)
        .map(|i| {
            let mut r = [0u8; 32];
            r[..4].copy_from_slice(&i.to_le_bytes());
            r
        })
        .find(|r| pred(&|number| owner_of(point_of(1, r, number, total))))
        .expect("a randomness exists")
}

/// Ana's record covers [0, 1500), Cat's [1500, 2500).
fn ana_or_cat(t: u64) -> usize {
    usize::from(t >= ANA_TXP)
}

// ---- sealing ----

#[test]
fn sealing_lays_the_records_end_to_end_in_batches_and_finishes_once_every_shard_is_sealed() {
    let mut f = four();
    f.env.at_seal_start(1);
    let (ana, cat) = (f.ana.account, f.cat.account);
    f.env.seal(1, &[ana]).unwrap();
    let e = f.env.finish_seal(1).unwrap_err();
    assert_eq!(code(e), te(TesoroError::SealIncomplete));
    // A second batch may repeat a sealed record: it is skipped.
    f.env.seal(1, &[ana, cat]).unwrap();
    f.env.finish_seal(1).unwrap();
    let (a_rec, c_rec) = (f.env.txp(1, ana).unwrap(), f.env.txp(1, cat).unwrap());
    assert_eq!((a_rec.sealed_start, a_rec.txp), (0, ANA_TXP));
    assert_eq!((c_rec.sealed_start, c_rec.txp), (ANA_TXP, CAT_TXP));
    let t = f.env.tournament(1);
    assert_eq!(t.total_txp, ANA_TXP + CAT_TXP);
    assert_eq!(t.stage, TournamentStage::Sealed);
    assert_eq!(
        f.env.finish_seal(1).map_err(code),
        Err(te(TesoroError::WrongTournamentStage))
    );
}

#[test]
fn seal_digest_is_independent_of_batches_and_retries() {
    // Python hashlib.sha256 over the previous 32 bytes, key, and struct.pack("<QQ", start, txp).
    let expected = [
        181, 245, 85, 215, 149, 161, 225, 151, 41, 112, 96, 238, 25, 180, 3, 17, 116, 28, 55, 41,
        98, 249, 142, 157, 174, 216, 78, 106, 135, 246, 124, 196,
    ];
    let ana = APk::new_from_array([7; 32]);
    let ben = APk::new_from_array([3; 32]);
    for split in [true, false] {
        let mut env = Env::with_settings(draw_settings());
        env.crowd_record(1, ana, 500);
        env.crowd_record(1, ben, 1_000);
        env.at_seal_start(1);
        assert_eq!(env.tournament(1).records_digest, [0; 32]);
        if split {
            env.seal(1, &[ana]).unwrap();
            assert_eq!(
                env.finish_seal(1).map_err(code),
                Err(te(TesoroError::SealIncomplete))
            );
            assert_eq!(
                env.tournament(1).records_digest,
                [
                    7, 45, 51, 5, 219, 93, 142, 129, 204, 122, 102, 83, 225, 148, 186, 86, 142,
                    126, 228, 17, 208, 184, 219, 193, 13, 108, 118, 224, 208, 81, 70, 113
                ]
            );
        }
        env.seal(1, &[ana, ben]).unwrap();
        assert_eq!(env.tournament(1).records_digest, expected);
        env.finish_seal(1).unwrap();
        assert_eq!(env.tournament(1).records_digest, expected);
    }
}

#[test]
fn sealing_waits_for_the_seal_grace() {
    let mut f = four();
    let t = f.env.tournament(1);
    f.env.set_time(t.end + t.rules.seal_grace_secs - 1);
    let ana = f.ana.account;
    assert_eq!(
        f.env.seal(1, &[ana]).map_err(code),
        Err(te(TesoroError::SealNotStarted))
    );
    assert_eq!(
        f.env.finish_seal(1).map_err(code),
        Err(te(TesoroError::SealNotStarted))
    );
}

#[test]
fn a_record_or_shard_passed_twice_in_one_batch_is_refused() {
    let mut f = four();
    f.env.at_seal_start(1);
    let ana = f.ana.account;
    let mut i = f.env.seal_ix(1, &[ana]);
    i.accounts.push(w(record_pda(1, ana)));
    assert_eq!(
        f.env.send_admin(&[i]).map_err(code),
        Err(te(TesoroError::DuplicateAccount))
    );
    let mut i = f.env.seal_ix(1, &[ana]);
    i.accounts.push(w(shard_of(1, ana)));
    assert_eq!(
        f.env.send_admin(&[i]).map_err(code),
        Err(te(TesoroError::DuplicateAccount))
    );
}

#[test]
fn a_tournament_with_no_records_seals_to_zero_txp() {
    let mut env = Env::with_settings(draw_settings());
    env.at_seal_start(1);
    env.finish_seal(1).unwrap();
    assert_eq!(env.tournament(1).total_txp, 0);
    assert_eq!(env.tournament(1).records_digest, [0; 32]);
}

#[test]
fn a_record_of_another_tournament_is_refused() {
    let mut f = four();
    // Tournament 2: Ben beats Dan, so Ben has a record there.
    let end = f.env.tournament(1).end;
    f.env.set_time(end + 2 * HOUR);
    f.env.open_tournament(2).unwrap();
    let (ben, dan) = (&f.ben, &f.dan);
    f.env.public_win(ben, dan, ONE);
    let ben_key = f.ben.account;
    let mut i = f.env.seal_ix(1, &[]);
    i.accounts.push(w(record_pda(2, ben_key)));
    i.accounts.push(w(shard_of(2, ben_key)));
    assert_eq!(
        f.env.send_admin(&[i]).map_err(code),
        Err(te(TesoroError::WrongRecord))
    );
}

// ---- review ----

#[test]
fn only_the_admin_may_exclude_and_only_during_review() {
    let mut f = four();
    let cat = f.cat.account;
    let admin = f.env.admin.insecure_clone();
    assert_eq!(
        f.env.exclude(1, cat, &admin).map_err(code),
        Err(te(TesoroError::WrongTournamentStage))
    );
    let holders = f.holders();
    f.env.seal_all(1, &holders);
    let stranger = f.ben.kp.insecure_clone();
    assert_eq!(
        f.env.exclude(1, cat, &stranger).map_err(code),
        Err(te(TesoroError::Unauthorized))
    );
    f.env.exclude(1, cat, &admin).unwrap();
    assert!(f.env.txp(1, cat).unwrap().excluded);
    let review_end = f.env.tournament(1).review_until();
    f.env.set_time(review_end);
    assert_eq!(
        f.env.exclude(1, cat, &admin).map_err(code),
        Err(te(TesoroError::ReviewOver))
    );
}

// ---- the draw request ----

#[test]
fn the_draw_waits_for_sealing_and_the_end_of_review() {
    let mut f = four();
    assert_eq!(
        f.env.request_draw(1).map_err(code),
        Err(te(TesoroError::WrongTournamentStage))
    );
    let holders = f.holders();
    f.env.seal_all(1, &holders);
    assert_eq!(
        f.env.request_draw(1).map_err(code),
        Err(te(TesoroError::ReviewNotOver))
    );
}

#[test]
fn the_payout_cap_freezes_47_50_of_a_68_pool_and_leaves_the_promised_46_75_in_it() {
    let mut f = sealed();
    assert_eq!(f.env.token(pool_pda(1)), 68 * USDO);
    let outside = f.env.supply_reserve_fees();
    f.env.request_draw(1).unwrap();
    assert_eq!(f.env.supply_reserve_fees(), outside);
    // 2,500 TXP x 0.019 = 47.50 USDO frozen. Grand 25% = 11.875, two big of 12.5% = 5.9375 each,
    // small share 23.75 = 23 prizes of 1 USDO; remainder 0.75. Promised 46.75 stays in the Pool;
    // the other 21.25 goes to the Rollover.
    let t = f.env.tournament(1);
    assert_eq!(t.frozen, 47_500_000);
    assert_eq!(
        (
            t.plan.grand,
            t.plan.big_each,
            t.plan.small_count,
            t.plan.remainder
        ),
        (11_875_000, 5_937_500, 23, 750_000)
    );
    assert_eq!(f.env.token(pool_pda(1)), 46_750_000);
    assert_eq!(f.env.token(rollover()), 21_250_000);
    // Frozen and planned; nobody asked yet.
    assert_eq!(
        (t.stage, t.req_asked, t.req_pending),
        (TournamentStage::Drawing, AskedFrom::Nobody, false)
    );
}

#[test]
fn a_rollover_tops_up_a_pool_under_the_cap() {
    // Ana and Ben each buy $200 of Gemas (Pool 2 x 170 = 340) and beat each other ten times at
    // $10: 20,000 TXP, a cap of 380. With 30 USDO already in the Rollover, Pool and Rollover
    // (370) are under the cap: all of it is frozen, the 30 pulled from the Rollover into the Pool.
    let mut env = Env::with_settings(draw_settings());
    let ana = env.player_with(200 * ONE);
    let ben = env.player_with(200 * ONE);
    for _ in 0..10 {
        env.public_win(&ana, &ben, TEN);
        env.public_win(&ben, &ana, TEN);
    }
    env.fund_rollover(30 * USDO);
    env.seal_all(1, &[ana.account, ben.account]);
    let review_end = env.tournament(1).review_until();
    env.set_time(review_end);
    assert_eq!(env.token(pool_pda(1)), 340 * USDO);
    env.request_draw(1).unwrap();
    // Frozen 370: grand 92.50, big 46.25 x 2, 185 small prizes of 1; nothing left over.
    let t = env.tournament(1);
    assert_eq!((t.total_txp, t.frozen), (20_000, 370 * USDO));
    assert_eq!((t.plan.small_count, t.plan.remainder), (185, 0));
    assert_eq!(env.token(pool_pda(1)), 370 * USDO);
    assert_eq!(env.token(rollover()), 0);
}

#[test]
fn a_tournament_with_no_txp_rolls_its_whole_pool_over_without_asking_for_randomness() {
    let mut env = Env::with_settings(draw_settings());
    env.player_with(20 * ONE);
    env.seal_all(1, &[]);
    let review_end = env.tournament(1).review_until();
    env.set_time(review_end);
    env.request_draw(1).unwrap();
    let t = env.tournament(1);
    assert_eq!((t.frozen, t.stage), (0, TournamentStage::RolledOver));
    assert!(!t.req_pending);
    assert_eq!(env.token(pool_pda(1)), 0);
    assert_eq!(env.token(rollover()), 17 * USDO);
    env.close_tournament(1).unwrap();
    assert_eq!(env.tournament(1).stage, TournamentStage::Closed);
    assert!(!env.exists(pool_pda(1)));
}

#[test]
fn tournaments_are_drawn_in_number_order() {
    let mut f = four();
    let holders = f.holders();
    let end = f.env.tournament(1).end;
    f.env.set_time(end);
    f.env.open_tournament(2).unwrap();
    f.env.seal_all(1, &holders);
    // Tournament 2 has no TXP; once it is sealed and reviewed it still waits for Tournament 1.
    f.env.seal_all(2, &[]);
    let review_end = f.env.tournament(2).review_until();
    f.env.set_time(review_end);
    assert_eq!(
        f.env.request_draw(2).map_err(code),
        Err(te(TesoroError::DrawOutOfOrder))
    );
    f.env.request_draw(1).unwrap();
    f.env.request_draw(2).unwrap();
    assert_eq!(f.env.tournament(2).stage, TournamentStage::RolledOver);
}

#[test]
fn the_rollover_goes_to_the_earliest_tournament_first_each_up_to_its_payout_cap() {
    // Tournament 1: Ana and Ben buy $200 each (Pool 340) and play twenty $10 Matches: 20,000
    // TXP, a cap of 380. Tournament 2: Cat and Dan do the same. The Rollover holds 50.
    // Tournament 1 draws first and takes 40 (340 + 40 = its cap of 380); Tournament 2 gets the
    // last 10 and freezes 350.
    let mut env = Env::with_settings(draw_settings());
    let ana = env.player_with(200 * ONE);
    let ben = env.player_with(200 * ONE);
    for _ in 0..10 {
        env.public_win(&ana, &ben, TEN);
        env.public_win(&ben, &ana, TEN);
    }
    let end = env.tournament(1).end;
    env.set_time(end);
    env.open_tournament(2).unwrap();
    let cat = env.player_with(200 * ONE);
    let dan = env.player_with(200 * ONE);
    for _ in 0..10 {
        env.public_win(&cat, &dan, TEN);
        env.public_win(&dan, &cat, TEN);
    }
    env.fund_rollover(50 * USDO);
    env.seal_all(1, &[ana.account, ben.account]);
    env.seal_all(2, &[cat.account, dan.account]);
    let review_end = env.tournament(2).review_until();
    env.set_time(review_end);
    assert_eq!(
        (env.token(pool_pda(1)), env.token(pool_pda(2))),
        (340 * USDO, 340 * USDO)
    );
    let outside = env.supply_reserve_fees();

    env.request_draw(1).unwrap();
    assert_eq!(env.tournament(1).frozen, 380 * USDO);
    assert_eq!(env.token(pool_pda(1)), 380 * USDO);
    assert_eq!(env.token(rollover()), 10 * USDO);

    env.request_draw(2).unwrap();
    let t2 = env.tournament(2);
    assert_eq!((t2.total_txp, t2.frozen), (20_000, 350 * USDO));
    // Grand 87.50, big 43.75 x 2, 175 small prizes of 1: all 350 promised.
    assert_eq!((t2.plan.small_count, t2.plan.remainder), (175, 0));
    assert_eq!(env.token(pool_pda(2)), 350 * USDO);
    assert_eq!(env.token(rollover()), 0);
    assert_eq!(env.supply_reserve_fees(), outside);
}

// ---- the VRF answer ----

/// Sealed, review over, prize money frozen and the draw's clock started at `draw_from`.
fn drawing(backup: BackupVrf) -> (Four, i64) {
    let mut f = sealed_with(backup);
    f.env.request_draw(1).unwrap();
    let from = f.env.tournament(1).draw_from;
    (f, from)
}

const ANSWER: [u8; 64] = [5; 64];

fn sha256(bytes: &[u8]) -> [u8; 32] {
    anchor_lang::solana_program::hash::hash(bytes).to_bytes()
}

#[test]
fn the_draw_request_freezes_the_money_and_starts_the_clock_without_asking_anyone() {
    let (f, from) = drawing(BackupVrf::None);
    let t = f.env.tournament(1);
    assert_eq!(
        (t.stage, t.req_asked, t.req_pending, from),
        (
            TournamentStage::Drawing,
            AskedFrom::Nobody,
            false,
            f.env.now()
        )
    );
    let mut f = f;
    // Nothing was asked, so nothing can answer.
    let e = f
        .env
        .callback_as(1, 0, RANDOMNESS, vrf_identity())
        .unwrap_err();
    assert_eq!(code(e), te(TesoroError::StaleRequest));
}

#[test]
fn only_the_vrf_identity_answering_the_latest_magicblock_request_draws() {
    let (mut f, _) = drawing(BackupVrf::None);
    f.env.ask_magicblock(1).unwrap();
    let impostor = a(Keypair::new().pubkey());
    let e = f.env.callback_as(1, 0, RANDOMNESS, impostor).unwrap_err();
    assert_eq!(
        code(e),
        anchor(anchor_lang::error::ErrorCode::ConstraintAddress)
    );
    let e = f
        .env
        .callback_as(1, 1, RANDOMNESS, vrf_identity())
        .unwrap_err();
    assert_eq!(code(e), te(TesoroError::StaleRequest));
    f.env.callback(1, RANDOMNESS).unwrap();
    let t = f.env.tournament(1);
    assert_eq!(
        (t.stage, t.randomness, t.drawn_at),
        (TournamentStage::Drawn, RANDOMNESS, f.env.now())
    );
    // A second answer, even to the same request, changes nothing.
    let e = f
        .env
        .callback_as(1, 0, [9; 32], vrf_identity())
        .unwrap_err();
    assert_eq!(code(e), te(TesoroError::StaleRequest));
}

#[test]
fn one_request_per_window_so_a_withheld_answer_cannot_be_replaced_inside_it() {
    let (mut f, from) = drawing(BackupVrf::None);
    f.env.ask_magicblock(1).unwrap();
    assert_eq!(
        f.env.ask_magicblock(1).map_err(code),
        Err(te(TesoroError::AlreadyAsked))
    );
    // 30 s left: still window 0's turn, already asked. 29 s left: no more asking in it.
    f.env.set_time(from + 120);
    assert_eq!(
        f.env.ask_magicblock(1).map_err(code),
        Err(te(TesoroError::AlreadyAsked))
    );
    f.env.set_time(from + 121);
    assert_eq!(
        f.env.ask_magicblock(1).map_err(code),
        Err(te(TesoroError::NotThisWindow))
    );
    // Window 1 (150 s to 300 s): a new request under nonce 1; window 0's answer is stale.
    f.env.set_time(from + 150);
    f.env.ask_magicblock(1).unwrap();
    assert_eq!(f.env.tournament(1).req_window, 1);
    let e = f
        .env
        .callback_as(1, 0, RANDOMNESS, vrf_identity())
        .unwrap_err();
    assert_eq!(code(e), te(TesoroError::StaleRequest));
    f.env.callback(1, RANDOMNESS).unwrap();
    assert_eq!(f.env.tournament(1).stage, TournamentStage::Drawn);
}

#[test]
fn a_magicblock_request_needs_30_seconds_left_and_its_answer_counts_only_inside_its_window() {
    let (mut f, from) = drawing(BackupVrf::Orao);
    // Window 23 runs from 3,450 s to 3,600 s; missed windows are skipped.
    f.env.set_time(from + 3_571);
    assert_eq!(
        f.env.ask_magicblock(1).map_err(code),
        Err(te(TesoroError::NotThisWindow))
    );
    f.env.set_time(from + 3_570);
    f.env.ask_magicblock(1).unwrap();
    let t = f.env.tournament(1);
    assert_eq!((t.req_window, t.req_end), (23, from + 3_600));
    f.env.set_time(from + 3_600);
    let e = f.env.callback(1, RANDOMNESS).unwrap_err();
    assert_eq!(code(e), te(TesoroError::AnswerTooLate));
}

#[test]
fn after_an_hour_without_magicblock_the_orao_backup_draws() {
    let (mut f, from) = drawing(BackupVrf::Orao);
    // MagicBlock gets windows 0..23, one request each, and never answers.
    for window in 0..24 {
        f.env.set_time(from + 150 * window);
        f.env.ask_magicblock(1).unwrap();
        assert_eq!(f.env.tournament(1).req_window, window as u64);
    }
    f.env.set_time(from + 3_599);
    assert_eq!(
        f.env.commit_orao(1).map_err(code),
        Err(te(TesoroError::NotThisWindow))
    );
    f.env.set_time(from + 3_600);
    assert_eq!(
        f.env.ask_magicblock(1).map_err(code),
        Err(te(TesoroError::NotThisWindow))
    );
    f.env.commit_orao(1).unwrap();
    assert_eq!(
        f.env.commit_orao(1).map_err(code),
        Err(te(TesoroError::AlreadyAsked))
    );
    let t = f.env.tournament(1);
    assert_eq!((t.req_asked, t.req_window), (AskedFrom::Orao, 24));
    assert_eq!(
        t.orao_request,
        APk::find_program_address(
            &[tesoro_core::orao::REQUEST_SEED, &t.orao_seed],
            &orao_program()
        )
        .0
    );
    f.env.ask_orao(1).unwrap();
    // ORAO has not answered: nothing to draw with yet.
    f.env.orao_pending(1);
    assert_eq!(
        f.env.draw_from_orao(1).map_err(code),
        Err(te(TesoroError::NotAnswered))
    );
    // A late answer to MagicBlock's window-0 request is refused.
    let e = f
        .env
        .callback_as(1, 0, RANDOMNESS, vrf_identity())
        .unwrap_err();
    assert_eq!(code(e), te(TesoroError::StaleRequest));

    f.env.orao_answers(1, ANSWER);
    f.env.draw_from_orao(1).unwrap();
    let t = f.env.tournament(1);
    assert_eq!(
        (t.stage, t.randomness, t.req_pending),
        (TournamentStage::Drawn, sha256(&ANSWER), false)
    );
    // The prizes land where the shared rules put them for that randomness.
    assert_eq!(
        f.env.point(1, 0),
        point_of(1, &sha256(&ANSWER), 0, ANA_TXP + CAT_TXP)
    );
    assert_eq!(
        f.env.draw_from_orao(1).map_err(code),
        Err(te(TesoroError::StaleRequest))
    );
}

#[test]
fn a_published_orao_answer_cannot_be_skipped_and_draws_even_late() {
    let (mut f, from) = drawing(BackupVrf::Orao);
    f.env.set_time(from + 3_600);
    f.env.commit_orao(1).unwrap();
    // Someone else paid for ORAO's request for our seed; ORAO answers before we ever asked.
    f.env.orao_answers(1, ANSWER);
    let candidate = f.env.tournament(1).orao_request;
    // Window 25 (4,200 s) is MagicBlock's, but the answer is there: moving on is refused.
    f.env.set_time(from + 4_200);
    let wrong = f
        .env
        .ask_magicblock_ix(1, Some(APk::new_unique()), MAX_ASK_LAMPORTS);
    assert_eq!(
        f.env.send_admin(&[wrong]).map_err(code),
        Err(te(TesoroError::WrongBackupAnswer))
    );
    let without = f.env.ask_magicblock_ix(1, None, MAX_ASK_LAMPORTS);
    assert_eq!(
        f.env.send_admin(&[without]).map_err(code),
        Err(te(TesoroError::WrongBackupAnswer))
    );
    assert_eq!(
        f.env.ask_magicblock(1).map_err(code),
        Err(te(TesoroError::BackupAnswered))
    );
    // Window 26 (4,350 s) with window 25 skipped: a new ORAO seed is refused too.
    f.env.set_time(from + 4_350);
    assert_eq!(
        f.env.commit_orao(1).map_err(code),
        Err(te(TesoroError::BackupAnswered))
    );
    f.env.set_time(from + 9_000);
    f.env.draw_from_orao_with(1, candidate).unwrap();
    let t = f.env.tournament(1);
    assert_eq!(
        (t.stage, t.randomness, t.drawn_at),
        (TournamentStage::Drawn, sha256(&ANSWER), from + 9_000)
    );
    // The claim window starts when Tesoro takes the answer.
    assert_eq!(t.claim_until(), from + 9_000 + t.rules.claim_secs);
}

#[test]
fn when_orao_is_down_too_magicblock_and_orao_take_turns_and_old_answers_are_stale() {
    let (mut f, from) = drawing(BackupVrf::Orao);
    f.env.set_time(from + 3_600);
    f.env.commit_orao(1).unwrap();
    f.env.ask_orao(1).unwrap();
    f.env.orao_pending(1);
    let first = f.env.tournament(1);
    // Window 25: MagicBlock, past the still-unanswered ORAO request.
    f.env.set_time(from + 4_200);
    f.env.ask_magicblock(1).unwrap();
    assert_eq!(f.env.tournament(1).req_window, 25);
    // ORAO now answers the window-24 seed: too late, a later request was made.
    f.env
        .put_orao_request(first.orao_request, orao_fulfilled(first.orao_seed, ANSWER));
    assert_eq!(
        f.env
            .draw_from_orao_with(1, first.orao_request)
            .map_err(code),
        Err(te(TesoroError::StaleRequest))
    );
    // Window 26: ORAO again, under a new seed; the window-24 answer is not the candidate.
    f.env.set_time(from + 4_350);
    f.env.commit_orao(1).unwrap();
    let second = f.env.tournament(1);
    assert_eq!(second.req_window, 26);
    assert_ne!(second.orao_seed, first.orao_seed);
    assert_eq!(
        f.env
            .draw_from_orao_with(1, first.orao_request)
            .map_err(code),
        Err(te(TesoroError::WrongBackupAnswer))
    );
    // Window 27: MagicBlock answers this time.
    f.env.set_time(from + 4_950);
    f.env.ask_magicblock(1).unwrap();
    f.env.callback(1, RANDOMNESS).unwrap();
    assert_eq!(f.env.tournament(1).randomness, RANDOMNESS);
}

#[test]
fn only_a_fulfilled_orao_request_for_the_candidates_seed_counts_as_an_answer() {
    let (mut f, from) = drawing(BackupVrf::Orao);
    f.env.set_time(from + 3_600);
    f.env.commit_orao(1).unwrap();
    let t = f.env.tournament(1);
    let wrong_request = f
        .env
        .ask_orao_ix(1, APk::new_unique(), orao_treasury(), MAX_ASK_LAMPORTS);
    assert_eq!(
        f.env.send_admin(&[wrong_request]).map_err(code),
        Err(te(TesoroError::WrongBackupAnswer))
    );
    let wrong_treasury = f
        .env
        .ask_orao_ix(1, t.orao_request, APk::new_unique(), MAX_ASK_LAMPORTS);
    assert_eq!(
        f.env.send_admin(&[wrong_treasury]).map_err(code),
        Err(te(TesoroError::InvalidAccount))
    );
    // The answer for another seed, at the right address.
    f.env
        .put_orao_request(t.orao_request, orao_fulfilled([1; 32], ANSWER));
    assert_eq!(
        f.env.draw_from_orao(1).map_err(code),
        Err(te(TesoroError::NotAnswered))
    );
    // One byte longer than ORAO's fulfilled layout.
    let mut longer = orao_fulfilled(t.orao_seed, ANSWER);
    longer.push(0);
    f.env.put_orao_request(t.orao_request, longer);
    assert_eq!(
        f.env.draw_from_orao(1).map_err(code),
        Err(te(TesoroError::NotAnswered))
    );
    // The right bytes in an account ORAO does not own.
    f.env.put_owned(
        t.orao_request,
        orao_fulfilled(t.orao_seed, ANSWER),
        APk::new_unique(),
    );
    assert_eq!(
        f.env.draw_from_orao(1).map_err(code),
        Err(te(TesoroError::NotAnswered))
    );
    // The request exists already (someone else asked): nothing more to ask.
    f.env.orao_pending(1);
    assert_eq!(
        f.env.ask_orao(1).map_err(code),
        Err(te(TesoroError::BackupAlreadyAsked))
    );
    // The right answer anywhere else is not this draw's.
    let elsewhere = APk::new_unique();
    f.env
        .put_orao_request(elsewhere, orao_fulfilled(t.orao_seed, ANSWER));
    assert_eq!(
        f.env.draw_from_orao_with(1, elsewhere).map_err(code),
        Err(te(TesoroError::WrongBackupAnswer))
    );
    f.env.orao_answers(1, ANSWER);
    f.env.draw_from_orao(1).unwrap();
}

#[test]
fn without_a_backup_magicblock_keeps_every_window() {
    let (mut f, from) = drawing(BackupVrf::None);
    f.env.set_time(from + 3_600);
    assert_eq!(
        f.env.commit_orao(1).map_err(code),
        Err(te(TesoroError::NoBackup))
    );
    f.env.ask_magicblock(1).unwrap();
    assert_eq!(f.env.tournament(1).req_window, 24);
}

#[test]
fn a_tournament_keeps_the_backup_it_opened_with_and_only_the_admin_sets_it() {
    let mut f = four();
    let outsider = Keypair::new();
    f.env.svm.airdrop(&outsider.pubkey(), SOL).unwrap();
    let i = ix(
        tesoro_core::accounts::SetAdmin {
            admin: a(outsider.pubkey()),
            config: config_pda(),
        },
        tesoro_core::instruction::SetBackupVrf {
            backup: BackupVrf::Orao,
        },
        vec![],
    );
    assert_eq!(
        f.env.send(&[i], &outsider, &[]).map_err(code),
        Err(te(TesoroError::Unauthorized))
    );
    f.env.set_backup_vrf(BackupVrf::Orao).unwrap();
    assert_eq!(f.env.config().backup_vrf, BackupVrf::Orao);
    assert_eq!(f.env.tournament(1).backup_vrf, BackupVrf::None);
    let end = f.env.tournament(1).end;
    f.env.set_time(end);
    f.env.open_tournament(2).unwrap();
    assert_eq!(f.env.tournament(2).backup_vrf, BackupVrf::Orao);
}

// ---- big prizes ----

#[test]
fn big_prizes_resolve_in_order_to_the_record_covering_each_point() {
    let mut f = drawn_with(RANDOMNESS);
    let holders = f.holders();
    assert_eq!(
        f.env.resolve_big(1, 1, &holders).map_err(code),
        Err(te(TesoroError::ResolveOutOfOrder))
    );
    // The record that does not cover the grand prize's point is refused.
    let number = f.env.big_number(1, 0);
    let point = f.env.point(1, number);
    let winner = f.env.covering(1, point, &holders);
    let other = holders.into_iter().find(|k| *k != winner).unwrap();
    assert_eq!(
        f.env.resolve_big_with(1, 0, Some(other)).map_err(code),
        Err(te(TesoroError::RecordDoesNotCover))
    );
    f.env.resolve_big(1, 0, &holders).unwrap();
    assert_eq!(f.env.tournament(1).big_winners[0], winner);
    assert_eq!(f.env.tournament(1).big_resolved, 1);
}

#[test]
fn a_big_prize_landing_on_an_account_that_already_won_one_rolls_forward() {
    let r = randomness_where(ANA_TXP + CAT_TXP, ana_or_cat, |owner| owner(0) == owner(1));
    let mut f = drawn_with(r);
    let holders = f.holders();
    f.env.resolve_big(1, 0, &holders).unwrap();
    f.env.resolve_big(1, 1, &holders).unwrap();
    let t = f.env.tournament(1);
    assert_ne!(t.big_winners[0], APk::default());
    assert_eq!(t.big_winners[1], APk::default());
    assert!(t.big_to_rollover.has(1));
}

#[test]
fn a_big_prize_landing_on_an_excluded_record_rolls_forward() {
    let r = randomness_where(ANA_TXP + CAT_TXP, ana_or_cat, |owner| owner(0) == 1);
    let mut f = four();
    let holders = f.holders();
    f.env.seal_all(1, &holders);
    let admin = f.env.admin.insecure_clone();
    let cat = f.cat.account;
    f.env.exclude(1, cat, &admin).unwrap();
    let review_end = f.env.tournament(1).review_until();
    f.env.set_time(review_end);
    f.env.draw(1, r);
    f.env.resolve_big(1, 0, &holders).unwrap();
    let t = f.env.tournament(1);
    assert_eq!(t.big_winners[0], APk::default());
    assert!(t.big_to_rollover.has(0));
}

/// Drawn so that Ana wins the grand prize.
fn ana_wins_grand() -> Four {
    let r = randomness_where(ANA_TXP + CAT_TXP, ana_or_cat, |owner| owner(0) == 0);
    let mut f = drawn_with(r);
    let holders = f.holders();
    f.env.resolve_big(1, 0, &holders).unwrap();
    f
}

#[test]
fn the_winner_claims_a_big_prize_with_the_id_checks_co_signature_into_their_wallets_usdo_account() {
    let mut f = ana_wins_grand();
    let pool = f.env.token(pool_pda(1));
    let outside = f.env.supply_reserve_fees();
    let ana = dup(&f.ana);
    f.env.claim_big(1, 0, &ana, [1; 32]).unwrap();
    assert_eq!(f.env.supply_reserve_fees(), outside);
    println!(
        "claim_big with ATA creation, three signers: {} CU, {} B",
        f.env.last_cu, f.env.last_size
    );
    assert_eq!(f.env.token(usdo_ata(f.ana.key)), 11_875_000);
    assert_eq!(f.env.token(pool_pda(1)), pool - 11_875_000);
    assert!(f.env.tournament(1).big_paid.has(0));
    let claim: KycClaim = f.env.load(kyc_claim_pda(1, &[1; 32]));
    assert_eq!((claim.n, claim.prize, claim.account), (1, 0, f.ana.account));
    // Paid once.
    let e = f.env.claim_big(1, 0, &ana, [2; 32]).unwrap_err();
    assert_eq!(code(e), te(TesoroError::PrizeNotClaimable));
}

fn dup(p: &Person) -> Person {
    Person {
        kp: p.kp.insecure_clone(),
        key: p.key,
        account: p.account,
        usdc: p.usdc,
        usdo: p.usdo,
    }
}

#[test]
fn a_claim_without_the_id_check_key_or_for_another_account_or_recipient_is_refused() {
    let mut f = ana_wins_grand();
    let (ana, cat) = (dup(&f.ana), dup(&f.cat));
    let admin = f.env.admin.insecure_clone();
    let expiry = f.env.now() + 600;
    let create = f.env.create_ata_ix(a(admin.pubkey()), ana.key);
    f.env.send(&[create], &admin, &[]).unwrap();

    // Another key in the KYC seat.
    let fake = Keypair::new();
    let i = f.env.claim_big_ix(
        1,
        0,
        a(admin.pubkey()),
        ana.key,
        a(fake.pubkey()),
        [1; 32],
        expiry,
        usdo_ata(ana.key),
    );
    let e = f.env.send(&[i], &admin, &[&ana.kp, &fake]).unwrap_err();
    assert_eq!(code(e), te(TesoroError::Unauthorized));

    // Cat, who did not win it.
    let create = f.env.create_ata_ix(a(admin.pubkey()), cat.key);
    f.env.send(&[create], &admin, &[]).unwrap();
    let kyc = f.env.kyc.insecure_clone();
    let i = f.env.claim_big_ix(
        1,
        0,
        a(admin.pubkey()),
        cat.key,
        a(kyc.pubkey()),
        [1; 32],
        expiry,
        usdo_ata(cat.key),
    );
    let e = f.env.send(&[i], &admin, &[&cat.kp, &kyc]).unwrap_err();
    assert_eq!(code(e), te(TesoroError::NotTheWinner));

    // Ana's prize sent to Cat's wallet.
    let i = f.env.claim_big_ix(
        1,
        0,
        a(admin.pubkey()),
        ana.key,
        a(kyc.pubkey()),
        [1; 32],
        expiry,
        usdo_ata(cat.key),
    );
    let e = f.env.send(&[i], &admin, &[&ana.kp, &kyc]).unwrap_err();
    // Cat's USDO account is not owned by Ana's wallet.
    assert_eq!(
        code(e),
        anchor(anchor_lang::error::ErrorCode::ConstraintTokenOwner)
    );

    // An approval past its expiry.
    let now = f.env.now();
    let i = f.env.claim_big_ix(
        1,
        0,
        a(admin.pubkey()),
        ana.key,
        a(kyc.pubkey()),
        [1; 32],
        now - 1,
        usdo_ata(ana.key),
    );
    let e = f.env.send(&[i], &admin, &[&ana.kp, &kyc]).unwrap_err();
    assert_eq!(code(e), te(TesoroError::KycExpired));
}

#[test]
fn the_same_person_cannot_claim_two_big_prizes_of_one_tournament() {
    // Ana wins the grand prize; Cat (the same person, by the ID check) wins big prize 1.
    let r = randomness_where(ANA_TXP + CAT_TXP, ana_or_cat, |owner| {
        owner(0) == 0 && owner(1) == 1
    });
    let mut f = drawn_with(r);
    let holders = f.holders();
    f.env.resolve_big(1, 0, &holders).unwrap();
    f.env.resolve_big(1, 1, &holders).unwrap();
    let (ana, cat) = (dup(&f.ana), dup(&f.cat));
    let person = [42; 32];
    f.env.claim_big(1, 0, &ana, person).unwrap();
    let e = f.env.claim_big(1, 1, &cat, person).unwrap_err();
    assert_eq!(
        code(e),
        0,
        "the claim record for this person already exists"
    );
    assert!(!f.env.tournament(1).big_paid.has(1));
}

#[test]
fn the_admin_may_void_an_unpaid_big_prize_inside_the_claim_window_and_it_rolls_forward() {
    let mut f = ana_wins_grand();
    let stranger = f.ben.kp.insecure_clone();
    assert_eq!(
        f.env.void_big(1, 0, &stranger).map_err(code),
        Err(te(TesoroError::Unauthorized))
    );
    let admin = f.env.admin.insecure_clone();
    f.env.void_big(1, 0, &admin).unwrap();
    let ana = dup(&f.ana);
    let e = f.env.claim_big(1, 0, &ana, [1; 32]).unwrap_err();
    assert_eq!(code(e), te(TesoroError::PrizeNotClaimable));
    let pool = f.env.token(pool_pda(1));
    let until = f.env.tournament(1).claim_until();
    f.env.set_time(until);
    f.env.roll_over(1).unwrap();
    assert_eq!(f.env.token(pool_pda(1)), 0);
    assert_eq!(f.env.token(rollover()), 21_250_000 + pool);
}

#[test]
fn a_claim_after_the_claim_window_is_refused() {
    let mut f = ana_wins_grand();
    let until = f.env.tournament(1).claim_until();
    f.env.set_time(until);
    let ana = dup(&f.ana);
    let e = f.env.claim_big(1, 0, &ana, [1; 32]).unwrap_err();
    assert_eq!(code(e), te(TesoroError::ClaimWindowClosed));
}

// ---- small prizes ----

#[test]
fn small_prizes_are_pushed_by_anyone_who_pays_the_wallets_usdo_account_rent() {
    let mut f = drawn_with(RANDOMNESS);
    let holders = f.holders();
    let stranger = Keypair::new();
    f.env.svm.airdrop(&stranger.pubkey(), 10 * SOL).unwrap();
    let before = f.env.lamports(a(stranger.pubkey()));
    let outside = f.env.supply_reserve_fees();
    for k in 0..23 {
        f.env.pay_small(1, k, &holders, &stranger).unwrap();
    }
    assert_eq!(f.env.supply_reserve_fees(), outside);
    let ana_got = f.env.token(usdo_ata(f.ana.key));
    let cat_got = f.env.token(usdo_ata(f.cat.key));
    assert_eq!(ana_got + cat_got, 23 * USDO);
    assert!(ana_got > 0 && cat_got > 0);
    assert!(
        f.env.lamports(a(stranger.pubkey())) < before,
        "the pusher paid the rent"
    );
    assert_eq!(f.env.token(pool_pda(1)), 46_750_000 - 23 * USDO);
    // Paid once; a prize the plan does not promise does not exist.
    let e = f.env.pay_small(1, 0, &holders, &stranger).unwrap_err();
    assert_eq!(code(e), te(TesoroError::PrizeNotClaimable));
    let i = f.env.pay_small_ix(1, 23, holders[0], Some(f.ana.key));
    assert_eq!(
        f.env.send(&[i], &stranger, &[]).map_err(code),
        Err(te(TesoroError::NoSuchPrize))
    );
}

#[test]
fn a_small_prize_must_go_to_the_record_covering_its_point() {
    let mut f = drawn_with(RANDOMNESS);
    let holders = f.holders();
    let number = f.env.small_number(1, 0);
    let point = f.env.point(1, number);
    let winner = f.env.covering(1, point, &holders);
    let other = holders.into_iter().find(|k| *k != winner).unwrap();
    let wallet = f.env.load::<TesoroAccount>(other).authority;
    let admin = f.env.admin.insecure_clone();
    let create = f.env.create_ata_ix(a(admin.pubkey()), wallet);
    let i = f.env.pay_small_ix(1, 0, other, Some(wallet));
    assert_eq!(
        f.env.send(&[create, i], &admin, &[]).map_err(code),
        Err(te(TesoroError::RecordDoesNotCover))
    );
}

#[test]
fn a_small_prize_on_an_excluded_record_goes_to_the_rollover() {
    let mut f = four();
    let holders = f.holders();
    f.env.seal_all(1, &holders);
    let admin = f.env.admin.insecure_clone();
    let cat = f.cat.account;
    f.env.exclude(1, cat, &admin).unwrap();
    let review_end = f.env.tournament(1).review_until();
    f.env.set_time(review_end);
    f.env.draw(1, RANDOMNESS);
    let rollover_before = f.env.token(rollover());
    let mut to_rollover = 0;
    for k in 0..23 {
        let number = f.env.small_number(1, k);
        let point = f.env.point(1, number);
        if f.env.covering(1, point, &holders) == cat {
            to_rollover += 1;
        }
        f.env.pay_small(1, k, &holders, &admin).unwrap();
    }
    assert!(
        to_rollover > 0,
        "the randomness puts some small prize on Cat"
    );
    assert_eq!(
        f.env.token(rollover()),
        rollover_before + to_rollover * USDO
    );
    assert_eq!(f.env.token(usdo_ata(f.ana.key)), (23 - to_rollover) * USDO);
}

// ---- rollover and closing ----

#[test]
fn after_the_claim_window_the_rest_rolls_over_and_the_tournament_closes_returning_rent() {
    let mut f = ana_wins_grand();
    let holders = f.holders();
    let admin = f.env.admin.insecure_clone();
    f.env.pay_small(1, 0, &holders, &admin).unwrap();
    assert_eq!(
        f.env.roll_over(1).map_err(code),
        Err(te(TesoroError::ClaimWindowOpen))
    );
    let ana_rec = f.env.txp(1, f.ana.account).unwrap();
    assert_eq!(
        f.env.close_record(1, f.ana.account).map_err(code),
        Err(te(TesoroError::WrongTournamentStage))
    );
    let until = f.env.tournament(1).claim_until();
    f.env.set_time(until);
    let i = f.env.pay_small_ix(1, 1, holders[0], Some(f.ana.key));
    assert_eq!(
        f.env.send(&[i], &admin, &[]).map_err(code),
        Err(te(TesoroError::ClaimWindowClosed))
    );
    let pool = f.env.token(pool_pda(1));
    let rollover_before = f.env.token(rollover());
    let outside = f.env.supply_reserve_fees();
    f.env.roll_over(1).unwrap();
    assert_eq!(f.env.token(rollover()), rollover_before + pool);
    assert_eq!(f.env.token(pool_pda(1)), 0);
    assert_eq!(f.env.supply_reserve_fees(), outside);
    f.env.close_tournament(1).unwrap();
    assert_eq!(f.env.tournament(1).stage, TournamentStage::Closed);
    let payer_before = f.env.lamports(ana_rec.payer);
    let rent = f.env.lamports(record_pda(1, f.ana.account));
    f.env.close_record(1, f.ana.account).unwrap();
    assert_eq!(f.env.lamports(ana_rec.payer), payer_before + rent);
    let k = tesoro_core::ledger::shard_of(&f.ana.account.to_bytes());
    f.env.close_shard(1, k).unwrap();
    assert!(!f.env.exists(shard_pda(1, k).0));
    // The number can never be opened again.
    assert!(f.env.exists(tournament_pda(1)));
}

#[test]
fn another_account_at_oraos_address_costs_only_that_window() {
    let (mut f, from) = drawing(BackupVrf::Orao);
    f.env.set_time(from + 3_600);
    f.env.commit_orao(1).unwrap();
    // Someone made ORAO's legacy request at our address first: ORAO-owned, another layout.
    let request = f.env.tournament(1).orao_request;
    f.env.put_orao_request(request, vec![1; 780]);
    assert_eq!(
        f.env.ask_orao(1).map_err(code),
        Err(te(TesoroError::BackupAlreadyAsked))
    );
    assert_eq!(
        f.env.draw_from_orao(1).map_err(code),
        Err(te(TesoroError::NotAnswered))
    );
    // Window 25 goes past it to MagicBlock, which answers.
    f.env.set_time(from + 4_200);
    f.env.ask_magicblock(1).unwrap();
    f.env.callback(1, RANDOMNESS).unwrap();
    assert_eq!(f.env.tournament(1).stage, TournamentStage::Drawn);
}

#[test]
fn setting_the_backup_after_a_tournament_opened_does_not_change_its_draw() {
    let (mut f, from) = drawing(BackupVrf::None);
    f.env.set_backup_vrf(BackupVrf::Orao).unwrap();
    f.env.set_time(from + 3_600);
    assert_eq!(
        f.env.commit_orao(1).map_err(code),
        Err(te(TesoroError::NoBackup))
    );
    f.env.ask_magicblock(1).unwrap();
    assert_eq!(f.env.tournament(1).req_window, 24);
}
