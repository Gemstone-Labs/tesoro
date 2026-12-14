//! Buying Gemas, cashing out, the Reserve's surplus and opening Tournaments, against the built
//! program (`pnpm build:programs` first).

mod common;

use anchor_lang::error::ErrorCode as AnchorCode;
use common::*;
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use tesoro_core::error::TesoroError;
use tesoro_core::ledger::{CoreError, USDO};
use tesoro_core::state::*;

#[test]
fn a_20_gema_usdc_purchase_at_15_percent_pays_tesoro_3_and_pools_17() {
    let mut env = Env::new();
    let p = env.person();
    let before = env.books(&p);
    env.buy(&p, 20 * ONE, PayWith::Usdc).unwrap();
    let after = env.books(&p);
    println!("buy_gemas (USDC): {} CU, {} B", env.last_cu, env.last_size);
    assert_eq!(before.player_usdc - after.player_usdc, 20 * USDO);
    assert_eq!(after.fee - before.fee, 3 * USDO);
    assert_eq!(after.reserve - before.reserve, 17 * USDO);
    assert_eq!(after.supply - before.supply, 17 * USDO);
    assert_eq!(after.pool - before.pool, 17 * USDO);
    assert_eq!(after.gemas - before.gemas, 20 * ONE);
}

#[test]
fn a_20_gema_usdo_purchase_burns_the_fee_and_pools_the_rest() {
    let mut env = Env::new();
    let p = env.person();
    env.grant_usdo(&p, 100 * USDO);
    let before = env.books(&p);
    env.buy(&p, 20 * ONE, PayWith::Usdo).unwrap();
    let after = env.books(&p);
    println!("buy_gemas (USDO): {} CU, {} B", env.last_cu, env.last_size);
    assert_eq!(before.player_usdo - after.player_usdo, 20 * USDO);
    assert_eq!(before.supply - after.supply, 3 * USDO);
    assert_eq!(before.reserve - after.reserve, 3 * USDO);
    assert_eq!(after.fee - before.fee, 3 * USDO);
    assert_eq!(after.pool - before.pool, 17 * USDO);
    assert_eq!(after.player_usdc, before.player_usdc);
    assert_eq!(after.gemas - before.gemas, 20 * ONE);
}

#[test]
fn a_100_usdo_cash_out_at_5_percent_pays_95() {
    let mut env = Env::new();
    let p = env.person();
    env.grant_usdo(&p, 100 * USDO);
    let before = env.books(&p);
    env.cash_out(&p, 100 * USDO, 95 * USDO).unwrap();
    let after = env.books(&p);
    println!("cash_out: {} CU, {} B", env.last_cu, env.last_size);
    assert_eq!(after.player_usdc - before.player_usdc, 95 * USDO);
    assert_eq!(after.fee - before.fee, 5 * USDO);
    assert_eq!(before.reserve - after.reserve, 100 * USDO);
    assert_eq!(before.supply - after.supply, 100 * USDO);
    assert_eq!(after.player_usdo, 0);
}

#[test]
fn a_cash_out_below_1_usdo_or_the_players_minimum_is_refused() {
    let mut env = Env::new();
    let p = env.person();
    env.grant_usdo(&p, 100 * USDO);
    let e = env.cash_out(&p, USDO - 1, 0).unwrap_err();
    assert_eq!(code(e), ce(CoreError::BelowMinimum));
    let e = env.cash_out(&p, 100 * USDO, 95 * USDO + 1).unwrap_err();
    assert_eq!(code(e), ce(CoreError::ReceivedBelowMin));
    env.cash_out(&p, USDO, 0).unwrap();
}

#[test]
fn a_purchase_above_the_players_max_fee_or_of_part_of_a_gema_is_refused() {
    let mut env = Env::new();
    let p = env.person();
    let i = env.buy_ix(&p, 20 * ONE, 1_499, PayWith::Usdc);
    let e = env.send(&[i], &p.kp, &[]).unwrap_err();
    assert_eq!(code(e), ce(CoreError::FeeAboveMax));
    let e = env.buy(&p, ONE + 1, PayWith::Usdc).unwrap_err();
    assert_eq!(code(e), ce(CoreError::NotWholeGemas));
    let e = env.buy(&p, 0, PayWith::Usdc).unwrap_err();
    assert_eq!(code(e), ce(CoreError::NotWholeGemas));
}

#[test]
fn paying_with_the_wrong_token_is_refused() {
    let mut env = Env::new();
    let p = env.person();
    env.grant_usdo(&p, 50 * USDO);
    // the USDO account named as if it held USDC, and the other way round
    let mut i = env.buy_ix(&p, ONE, 1_500, PayWith::Usdc);
    i.accounts[6].pubkey = s(p.usdo);
    assert_eq!(
        code(env.send(&[i], &p.kp, &[]).unwrap_err()),
        te(TesoroError::WrongMint)
    );
    let mut i = env.buy_ix(&p, ONE, 1_500, PayWith::Usdo);
    i.accounts[6].pubkey = s(p.usdc);
    assert_eq!(
        code(env.send(&[i], &p.kp, &[]).unwrap_err()),
        te(TesoroError::WrongMint)
    );
}

#[test]
fn the_pinned_reserve_fee_account_and_pool_cannot_be_swapped() {
    let mut env = Env::new();
    let p = env.person();
    let other = env.person();
    for at in [7usize, 8] {
        let mut i = env.buy_ix(&p, ONE, 1_500, PayWith::Usdc);
        i.accounts[at].pubkey = s(other.usdc);
        let e = env.send(&[i], &p.kp, &[]).unwrap_err();
        assert_eq!(
            code(e),
            anchor(AnchorCode::ConstraintAddress),
            "account {at}"
        );
    }
    let mut i = env.buy_ix(&p, ONE, 1_500, PayWith::Usdc);
    i.accounts[5].pubkey = s(other.usdo);
    let e = env.send(&[i], &p.kp, &[]).unwrap_err();
    assert_eq!(code(e), anchor(AnchorCode::ConstraintSeeds));
}

#[test]
fn a_break_or_self_exclusion_refuses_purchases_but_never_cash_outs() {
    let mut env = Env::new();
    let p = env.person();
    env.grant_usdo(&p, 10 * USDO);
    env.set_break(&p, 1);
    let e = env.buy(&p, ONE, PayWith::Usdc).unwrap_err();
    assert_eq!(code(e), ce(CoreError::OnBreak));
    env.cash_out(&p, 5 * USDO, 0).unwrap();

    let q = env.person();
    env.grant_usdo(&q, 10 * USDO);
    env.set_self_exclusion(&q, 6);
    let e = env.buy(&q, ONE, PayWith::Usdo).unwrap_err();
    assert_eq!(code(e), ce(CoreError::SelfExcluded));
    env.cash_out(&q, 10 * USDO, 0).unwrap();
}

#[test]
fn donations_and_direct_burns_break_nothing_and_only_the_surplus_is_swept() {
    let mut env = Env::new();
    let p = env.player_with(20 * ONE);
    env.grant_usdo(&p, 50 * USDO);
    // a stranger donates 7 USDC to the Reserve; the Player burns 4 USDO themselves
    let donor = env.person();
    let give = spl_transfer(donor.usdc, reserve(), donor.key, 7 * USDO);
    env.send(&[give], &donor.kp, &[]).unwrap();
    let burn = spl_burn(p.usdo, usdo_mint(), p.key, 4 * USDO);
    env.send(&[burn], &p.kp, &[]).unwrap();
    assert_eq!(env.token(reserve()) - env.supply(), 11 * USDO);

    // buying and cashing out still work
    env.buy(&p, 10 * ONE, PayWith::Usdo).unwrap();
    env.cash_out(&p, 20 * USDO, 0).unwrap();
    env.buy(&p, 5 * ONE, PayWith::Usdc).unwrap();

    // only the admin sweeps, and only the surplus
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), SOL).unwrap();
    let i = env.sweep_ix(a(stranger.pubkey()));
    let e = env.send(&[i], &stranger, &[]).unwrap_err();
    assert_eq!(code(e), te(TesoroError::Unauthorized));
    let fee_before = env.token(env.fee_account);
    let i = env.sweep_ix(a(env.admin.pubkey()));
    env.send_admin(&[i]).unwrap();
    assert_eq!(env.token(env.fee_account) - fee_before, 11 * USDO);
    assert_eq!(env.token(reserve()), env.supply());
    let i = env.sweep_ix(a(env.admin.pubkey()));
    assert_eq!(
        code(env.send_admin(&[i]).unwrap_err()),
        te(TesoroError::NoSurplus)
    );
    // every USDO left can still be cashed out
    let left = env.token(p.usdo);
    env.cash_out(&p, left, 0).unwrap();
}

#[test]
fn tournaments_open_gapless_back_to_back_with_their_rules_snapshotted() {
    let mut env = Env::new();
    let t1 = env.tournament(1);
    assert_eq!((t1.n, t1.start, t1.end), (1, T0, T0 + DAY));
    assert_eq!(t1.rules.max_payout_per_txp, 19_000);

    // not before Tournament 1 has ended, and never out of order
    assert_eq!(
        code(env.open_tournament(2).unwrap_err()),
        ce(CoreError::TournamentNotEnded)
    );
    env.set_time(T0 + DAY);
    let skip = env.open_tournament_ix(3);
    let e = env.send_admin(&[skip]).unwrap_err();
    assert_eq!(code(e), anchor(AnchorCode::AccountNotInitialized));

    // new settings apply to the next Tournament only
    let mut changed = settings();
    changed.max_payout_per_txp = 12_000;
    changed.tournament_secs = 2 * DAY;
    let fee = env.fee_account;
    env.update_config(changed, fee).unwrap();
    env.set_time(T0 + DAY + 500);
    env.open_tournament(2).unwrap();
    let (t1, t2) = (env.tournament(1), env.tournament(2));
    assert_eq!(t1.rules.max_payout_per_txp, 19_000);
    assert_eq!((t2.start, t2.end), (T0 + DAY, T0 + 3 * DAY));
    assert_eq!(t2.rules.max_payout_per_txp, 12_000);
    assert_eq!(env.config().latest_tournament, 2);
    // a number is never opened twice
    env.svm.expire_blockhash();
    assert!(env.open_tournament(2).is_err());
}

#[test]
fn purchases_go_to_the_running_tournaments_pool_and_stop_between_tournaments() {
    let mut env = Env::new();
    let p = env.person();
    env.buy(&p, 10 * ONE, PayWith::Usdc).unwrap();
    env.set_time(T0 + DAY);
    let e = env.buy(&p, 10 * ONE, PayWith::Usdc).unwrap_err();
    assert_eq!(code(e), ce(CoreError::NoRunningTournament));
    env.open_tournament(2).unwrap();
    env.buy(&p, 10 * ONE, PayWith::Usdc).unwrap();
    assert_eq!(env.token(pool_pda(1)), 85 * USDO / 10);
    assert_eq!(env.token(pool_pda(2)), 85 * USDO / 10);
}

#[test]
fn only_cores_upgrade_authority_initializes_the_config() {
    let mut env = Env::bare();
    let core_data = a(program_data_address(s(tesoro_core::ID)));
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 10 * SOL).unwrap();
    // whoever calls first after a deploy does not become the admin
    let e = env
        .init_config_as(&stranger, core_data, settings())
        .unwrap_err();
    assert_eq!(code(e), te(TesoroError::Unauthorized));
    // nor with the ProgramData of a program the stranger does control
    let own = Keypair::new().pubkey();
    forge_upgradeable_program(&mut env.svm, own, Some(stranger.pubkey()), 1);
    let e = env
        .init_config_as(&stranger, a(program_data_address(own)), settings())
        .unwrap_err();
    assert_eq!(code(e), te(TesoroError::Unauthorized));
    assert!(env.svm.get_account(&s(config_pda())).is_none());
    // an immutable core (no upgrade authority) has nobody who may
    let pd = program_data_address(s(tesoro_core::ID));
    let live = env.svm.get_account(&pd).unwrap();
    let mut frozen = live.clone();
    frozen.data[12] = 0;
    env.svm.set_account(pd, frozen).unwrap();
    let e = env.init_config(settings()).unwrap_err();
    assert_eq!(code(e), te(TesoroError::Unauthorized));
    env.svm.set_account(pd, live).unwrap();
    env.init_config(settings()).unwrap();
    assert_eq!(env.config().admin, a(env.admin.pubkey()));
}

#[test]
fn the_config_refuses_out_of_bounds_settings_and_a_fee_account_that_is_the_reserve() {
    let mut env = Env::bare();
    let mut bad = settings();
    bad.max_payout_per_txp = 20_001;
    assert_eq!(
        code(env.init_config(bad).unwrap_err()),
        ce(CoreError::InvalidConfig)
    );
    let mut bad = settings();
    bad.max_payout_per_txp = 0;
    assert_eq!(
        code(env.init_config(bad).unwrap_err()),
        ce(CoreError::InvalidConfig)
    );
    // a USDC mint of other than 6 decimals is refused: Gemas, USDO and USDC share one base unit
    let usdc = env.usdc_mint;
    let admin = a(env.admin.pubkey());
    put_mint(&mut env.svm, usdc, admin, 0);
    let mut acct = env.svm.get_account(&s(usdc)).unwrap();
    acct.data[44] = 9;
    env.svm.set_account(s(usdc), acct).unwrap();
    let e = env.init_config(settings()).unwrap_err();
    assert_eq!(code(e), anchor(AnchorCode::ConstraintMintDecimals));
    put_mint(&mut env.svm, usdc, admin, 0);
    env.init_config(settings()).unwrap();
    let c = env.config();
    assert_eq!(c.usdo_mint, usdo_mint());
    assert_eq!(c.reserve, reserve());
    assert_eq!(c.rollover, rollover());
    assert_eq!(c.fee_account, env.fee_account);
    assert_eq!(c.rules_version, RULES_VERSION);
    // the Reserve can never be named as the fee account
    let e = env.update_config(settings(), reserve()).unwrap_err();
    assert_eq!(code(e), te(TesoroError::AliasedAccount));
}
