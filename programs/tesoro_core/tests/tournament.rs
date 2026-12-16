//! The main seam (spec "Testing Decisions"): one Tournament run end to end on the real program,
//! from purchases to cash-out, at the worked example's numbers. Ana, Ben and the other named
//! Players act through the program; "the crowd" (everyone else whose wins make up the 10,000,000
//! TXP and the 170,000 USDO Pool) is written directly as four large TXP records and a Pool
//! deposit, since playing thousands of Matches would add nothing. The Railcar ride goes through
//! the many-seat path with the test Game's settle authority signing, as Railcar's authority PDA
//! does by CPI.

mod common;

use anchor_lang::prelude::Pubkey as APk;
use common::draw::*;
use common::many_seat::*;
use common::*;
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use tesoro_core::error::TesoroError;
use tesoro_core::ledger::USDO;
use tesoro_core::state::*;
use tesoro_core::MatchResult;

const TOTAL_TXP: u64 = 10_000_000;
const POOL: u64 = 170_000 * USDO;

fn dup(p: &Person) -> Person {
    Person {
        kp: p.kp.insecure_clone(),
        key: p.key,
        account: p.account,
        usdc: p.usdc,
        usdo: p.usdo,
    }
}

/// A randomness for which small prize `k` lands in `[from, to)` of the line.
fn small_prize_lands_in(env: &Env, k: u32, from: u64, to: u64) -> [u8; 32] {
    let plan = env.tournament(1).plan.plan();
    let number = plan
        .number(tournament_rules::plan::Prize::Small(k))
        .expect("prize");
    (0u32..5_000_000)
        .map(|i| {
            let mut r = [0u8; 32];
            r[..4].copy_from_slice(&i.to_le_bytes());
            r
        })
        .find(|r| (from..to).contains(&point_of(1, r, number, TOTAL_TXP)))
        .expect("a randomness exists")
}

#[test]
fn a_whole_tournament_from_purchase_to_cash_out() {
    let mut env = Env::new();
    let fee0 = env.token(env.fee_account);

    // 1. Ana buys 20 Gemas with $20 USDC; Ben buys 10 with 10 USDO. Tesoro gets 3.00 + 1.50 USDC;
    //    17 + 8.50 USDO goes to the Pool.
    let ana = env.player_with(20 * ONE);
    let ben = env.person();
    env.grant_usdo(&ben, 10 * USDO);
    env.buy(&ben, 10 * ONE, PayWith::Usdo).unwrap();
    assert_eq!(env.token(env.fee_account) - fee0, 4_500_000);
    assert_eq!(env.token(pool_pda(1)), 25_500_000);

    // 2. A public Match at 5: both entries burned, Ana wins 500 TXP.
    env.public_win(&ana, &ben, FIVE);
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (15 * ONE, 5 * ONE));
    assert_eq!(env.txp(1, ana.account).unwrap().txp, 500);

    // 3. A private Challenge at 5: Ben wins both entries, no TXP.
    let m = env.paired(&ana, &ben, FIVE, true);
    env.settle(m, MatchResult::Joiner).unwrap();
    assert_eq!((env.gemas(&ana), env.gemas(&ben)), (10 * ONE, 10 * ONE));
    assert!(env.txp(1, ben.account).is_none());

    // Cat and Dan draw, then neither shows, then Dan beats Cat (Dan will be excluded).
    let cat = env.player_with(5 * ONE);
    let dan = env.player_with(5 * ONE);
    for result in [MatchResult::Draw, MatchResult::NoShow] {
        let m = env.paired(&cat, &dan, ONE, false);
        env.settle(m, result).unwrap();
    }
    assert_eq!((env.gemas(&cat), env.gemas(&dan)), (5 * ONE, 5 * ONE));
    env.public_win(&dan, &cat, ONE);

    // A Railcar ride: ten riders board, seat 9 is last off, then seat 0, then seat 4. They get
    // 300, 125 and 75 TXP (ticket 01's vectors) and every entry aboard is burned.
    let (car, riders) = env.boarded(10, MAX);
    env.depart(car).unwrap();
    env.place(car, &[9, 0, 4]).unwrap();
    let placed = [(9, 300), (0, 125), (4, 75)];
    for (seat, txp) in placed {
        assert_eq!(env.txp(1, riders[seat].account).unwrap().txp, txp);
    }
    assert!(riders.iter().all(|p| env.gemas(p) == 19 * ONE));

    // Eve and Fay pair just before the end; the Game settles after the seal grace, so Eve's TXP
    // goes to Tournament 2.
    let eve = env.player_with(ONE);
    let fay = env.player_with(ONE);
    let t1 = env.tournament(1);
    env.set_time(t1.end - 600);
    let late = env.paired(&eve, &fay, ONE, false);
    env.extend(late, t1.end + 2 * HOUR).unwrap();

    // The crowd: four Accounts whose records fill the line to 10,000,000 TXP, and the Pool to
    // 170,000 USDO. One person owns crowd[2] and crowd[3].
    let crowd: Vec<Person> = (0..4).map(|_| env.person()).collect();
    for c in &crowd {
        env.crowd_record(1, c.account, (TOTAL_TXP - 600 - 500) / 4);
    }
    let held = env.token(pool_pda(1));
    env.fund_pool(1, POOL - held);

    // Tournament 2 opens; Eve's late settle lands after Tournament 1's grace.
    env.set_time(t1.end);
    env.open_tournament(2).unwrap();
    env.set_time(t1.end + t1.rules.seal_grace_secs);
    env.settle_in(late, MatchResult::Opener, 2).unwrap();
    assert!(env.txp(1, eve.account).is_none());
    assert_eq!(env.txp(2, eve.account).unwrap().txp, 100);

    // 5. Sealing, in three batches: Ana's 500 TXP is [0, 500), Dan's 100 is [500, 600).
    let mut holders = vec![ana.account, dan.account];
    holders.extend(crowd.iter().map(|c| c.account));
    holders.extend(placed.iter().map(|&(seat, _)| riders[seat].account));
    env.seal(1, &holders[..2]).unwrap();
    env.seal(1, &holders[2..4]).unwrap();
    env.seal(1, &holders[1..]).unwrap();
    env.finish_seal(1).unwrap();
    assert_eq!(env.tournament(1).total_txp, TOTAL_TXP);
    assert_eq!(env.txp(1, ana.account).unwrap().sealed_start, 0);

    // Review: Dan is excluded.
    let admin = env.admin.insecure_clone();
    env.exclude(1, dan.account, &admin).unwrap();
    let review_end = env.tournament(1).review_until();
    env.set_time(review_end);

    // 4. The draw: 170,000 frozen (the cap allows 190,000), grand 42,500, ten of 4,250, 850 of 100.
    env.request_draw(1).unwrap();
    let t = env.tournament(1);
    assert_eq!(t.frozen, POOL);
    assert_eq!(
        (
            t.plan.grand,
            t.plan.big_each,
            t.plan.big_count,
            t.plan.small_count,
            t.plan.remainder
        ),
        (42_500 * USDO, 4_250 * USDO, 10, 850, 0)
    );
    // 6. The oracle's answer puts small prize 311 (prize number 322) in Ana's stretch.
    let randomness = small_prize_lands_in(&env, 311, 0, 500);
    env.ask_magicblock(1).unwrap();
    env.callback(1, randomness).unwrap();

    // Big prizes in order: with eleven draws over four crowd Accounts some land twice and roll.
    for prize in 0..=10 {
        env.resolve_big(1, prize, &holders).unwrap();
    }
    let t = env.tournament(1);
    let rolled = t.big_to_rollover.0.count_ones();
    assert!(rolled > 0, "a repeated Account's prize rolls forward");
    let won: Vec<(u8, APk)> = (0..=10u8)
        .filter(|i| !t.big_to_rollover.has(*i))
        .map(|i| (i, t.big_winners[usize::from(i)]))
        .collect();
    let mut accounts: Vec<APk> = won.iter().map(|(_, k)| *k).collect();
    accounts.sort();
    accounts.dedup();
    assert_eq!(accounts.len(), won.len(), "no Account holds two big prizes");

    // Claims: each winner after the ID check. crowd[2] and crowd[3] are one person: whichever
    // claims second is refused.
    let person_of = |k: APk| -> [u8; 32] {
        let i = crowd
            .iter()
            .position(|c| c.account == k)
            .expect("a crowd winner");
        [if i == 3 { 2 } else { i as u8 }; 32]
    };
    let mut paid_big = 0;
    let mut refused_second = false;
    for (prize, winner) in &won {
        let p = dup(crowd.iter().find(|c| c.account == *winner).unwrap());
        match env.claim_big(1, *prize, &p, person_of(*winner)) {
            Ok(()) => paid_big += env.tournament(1).plan.big_amount(*prize),
            Err(e) => {
                assert!(*winner == crowd[2].account || *winner == crowd[3].account);
                assert_eq!(code(e), 0, "the person's claim record exists");
                refused_second = true;
            }
        }
    }
    let both_won = [2, 3].iter().all(|i| accounts.contains(&crowd[*i].account));
    assert_eq!(refused_second, both_won);

    // Small prizes, pushed by Gus (a stranger who pays every new USDO account's rent), 850 in a
    // row; his process restarts halfway and carries on from what the chain says is unpaid.
    let gus = Keypair::new();
    env.svm.airdrop(&gus.pubkey(), 10 * SOL).unwrap();
    let mut worst = (0u64, 0usize);
    for k in 0..425 {
        env.pay_small(1, k, &holders, &gus).unwrap();
        worst = worst.max((env.last_cu, env.last_size));
    }
    // Restart: everything is read back from the Tournament's paid bitmap.
    let t = env.tournament(1);
    let todo: Vec<u32> = (0..850).filter(|k| !t.small_is_done(*k)).collect();
    assert_eq!(todo.len(), 425);
    let e = env.pay_small(1, 0, &holders, &gus).unwrap_err();
    assert_eq!(code(e), te(TesoroError::PrizeNotClaimable));
    for k in todo {
        env.pay_small(1, k, &holders, &gus).unwrap();
        worst = worst.max((env.last_cu, env.last_size));
    }
    println!(
        "pay_small with ATA creation, worst of 850: {} CU, {} B",
        worst.0, worst.1
    );
    assert!(env
        .tournament(1)
        .small_done
        .iter()
        .take(106)
        .all(|b| *b == 0xff));
    // Ana got small prize 311 (and maybe others) without doing anything.
    let ana_prizes = env.token(usdo_ata(ana.key));
    assert!(ana_prizes >= 100 * USDO);

    // After the claim window everything unpaid rolls over, and the Tournament closes.
    let until = env.tournament(1).claim_until();
    env.set_time(until);
    let rollover0 = env.token(rollover());
    let left = env.token(pool_pda(1));
    assert_eq!(
        left,
        POOL - paid_big - (850 * 100 * USDO - excluded_smalls(&env, dan.account))
    );
    env.roll_over(1).unwrap();
    assert_eq!(env.token(rollover()), rollover0 + left);
    env.close_tournament(1).unwrap();
    for k in &holders {
        env.close_record(1, *k).unwrap();
    }
    for k in 0..16u8 {
        if env.exists(shard_pda(1, k).0) {
            env.close_shard(1, k).unwrap();
        }
    }
    assert!(holders.iter().all(|k| !env.exists(record_pda(1, *k))));

    // 6. Ana cashes out 100 USDO from her wallet's USDO account: 95 USDC to her, 5 to Tesoro; the
    //    Reserve and the supply each shrink by 100.
    let ana_wallet = Person {
        usdo: usdo_ata(ana.key),
        ..dup(&ana)
    };
    let before = env.books(&ana_wallet);
    env.cash_out(&ana_wallet, 100 * USDO, 95 * USDO).unwrap();
    let after = env.books(&ana_wallet);
    assert_eq!(after.player_usdc - before.player_usdc, 95 * USDO);
    assert_eq!(after.fee - before.fee, 5 * USDO);
    assert_eq!(before.reserve - after.reserve, 100 * USDO);
    assert_eq!(before.supply - after.supply, 100 * USDO);
}

/// USDO of small prizes that landed on `excluded`'s record (sent to the Rollover, not the Pool).
fn excluded_smalls(env: &Env, excluded: APk) -> u64 {
    let r = env.txp(1, excluded).unwrap();
    (0..850)
        .filter(|k| r.covers(env.point(1, env.small_number(1, *k))))
        .count() as u64
        * 100
        * USDO
}

#[test]
fn measure_a_full_seal_batch() {
    let mut env = Env::with_settings(draw_settings());
    let people: Vec<Person> = (0..40).map(|_| env.person()).collect();
    for p in &people {
        env.crowd_record(1, p.account, 1_000);
    }
    env.at_seal_start(1);
    let keys: Vec<APk> = people.iter().map(|p| p.account).collect();
    // The most records a legacy transaction carries with their shards.
    // Shards follow the random keys, so every batch is sized to fit, not just the first.
    let fits = |env: &Env, keys: &[APk]| {
        (1..=keys.len())
            .rev()
            .find(|n| {
                let i = env.seal_ix(1, &keys[..*n]);
                let msg = solana_sdk::message::Message::new(&[i], Some(&env.admin.pubkey()));
                msg.serialize().len() + 1 + 64 <= 1_232
            })
            .unwrap()
    };
    let first = fits(&env, &keys);
    env.seal(1, &keys[..first]).unwrap();
    println!(
        "seal batch of {first} records with their shards: {} CU, {} B",
        env.last_cu, env.last_size
    );
    let mut rest = &keys[first..];
    while !rest.is_empty() {
        let n = fits(&env, rest);
        env.seal(1, &rest[..n]).unwrap();
        rest = &rest[n..];
    }
    env.finish_seal(1).unwrap();
    println!("finish_seal: {} CU, {} B", env.last_cu, env.last_size);
    assert_eq!(env.tournament(1).total_txp, 40_000);
}
