//! Many-seat Matches (cars) against the built program: boarding, the two result shapes, the TXP
//! the last three off get (ticket 01's vectors), paged refunds, and closing. The test Game's
//! settle authority signs directly, as Railcar's authority PDA does by CPI.
#![allow(clippy::result_large_err)]

mod common;

use anchor_lang::prelude::Pubkey as APk;
use common::*;
use litesvm::types::FailedTransactionMetadata as Failed;
use solana_sdk::instruction::{AccountMeta, Instruction};
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use tesoro_core::error::TesoroError;
use tesoro_core::instructions::many_seat::ManySeatResult;
use tesoro_core::ledger::lifecycle::RunKind;
use tesoro_core::ledger::lifecycle::MAX_MATCH_LIFETIME_SECS;
use tesoro_core::ledger::many_seat::{
    ManyStage, SeatState, BOARDING_MARGIN_SECS, REFUND_AFTER_SECS, SEATS_PER_PAGE,
};
use tesoro_core::ledger::{shard_of as shard_index, CoreError, RAILCAR_ENTRY};
use tesoro_core::state::*;
use tesoro_core::{accounts, instruction};

const MIN: u8 = 2;
/// The system program's "account already in use", from an `init` of an account that exists.
const ALREADY_IN_USE: u32 = 0;
const MAX: u8 = 100;

fn page_pda(car: APk, page: u8) -> APk {
    seat_page_pda(&car, page).0
}
fn mark_pda(car: APk, account: APk) -> APk {
    seat_mark_pda(&car, &account).0
}

impl Env {
    fn car(&self, car: APk) -> ManySeatMatch {
        let d = self.svm.get_account(&s(car)).expect("car").data;
        *bytemuck::from_bytes::<ManySeatMatch>(&d[DISC..ManySeatMatch::SPACE])
    }

    fn page(&self, car: APk, page: u8) -> SeatPage {
        let d = self
            .svm
            .get_account(&s(page_pda(car, page)))
            .expect("page")
            .data;
        *bytemuck::from_bytes::<SeatPage>(&d[DISC..SeatPage::SPACE])
    }

    fn open_car_ix(&self, opener: &Person, entry: u64, max: u8) -> (Instruction, APk) {
        let n = self.account(opener).next_match;
        let car = match_pda(opener.account, n);
        let i = ix(
            accounts::OpenManySeatMatch {
                payer: opener.key,
                opener_authority: opener.key,
                game_authority: a(self.game_auth.pubkey()),
                config: config_pda(),
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                opener_account: opener.account,
                match_state: car,
                system_program: anchor_lang::system_program::ID,
            },
            instruction::OpenManySeatMatch {
                entry,
                n,
                min_seats: MIN,
                max_seats: max,
                asset: 0,
            },
            vec![],
        );
        (i, car)
    }

    fn open_car(&mut self, opener: &Person, max: u8) -> APk {
        let (i, car) = self.open_car_ix(opener, RAILCAR_ENTRY, max);
        let auth = self.game_auth.insecure_clone();
        self.send(&[i], &opener.kp, &[&auth]).expect("open car");
        car
    }

    /// The first page with an empty seat, or the next page to create.
    fn page_with_room(&self, car: APk) -> u8 {
        let c = self.car(car).inner;
        (0..c.pages)
            .find(|&i| {
                self.page(car, i).seats[..c.page_slots(i)]
                    .iter()
                    .any(|seat| seat.state() == SeatState::Empty)
            })
            .unwrap_or(c.pages)
    }

    fn board_ix(&self, p: &Person, car: APk, page: u8, entry: u64) -> Instruction {
        ix(
            accounts::JoinManySeatMatch {
                payer: p.key,
                player_authority: p.key,
                seat_signer: p.key,
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                player_account: p.account,
                protections: p.protections(),
                match_state: car,
                seat_page: page_pda(car, page),
                seat_mark: mark_pda(car, p.account),
                system_program: anchor_lang::system_program::ID,
                event_authority: event_authority(),
                program: tesoro_core::ID,
            },
            instruction::JoinManySeatMatch { page, entry },
            vec![],
        )
    }

    fn board(&mut self, p: &Person, car: APk) -> Result<(), Failed> {
        let i = self.board_ix(p, car, self.page_with_room(car), RAILCAR_ENTRY);
        self.send(&[i], &p.kp, &[])
    }

    /// `n` riders with 20 Gemas each, all aboard a fresh car opened by the first.
    fn boarded(&mut self, n: usize, max: u8) -> (APk, Vec<Person>) {
        let riders: Vec<Person> = (0..n).map(|_| self.player_with(20 * ONE)).collect();
        let car = self.open_car(&riders[0], max);
        for p in &riders {
            self.board(p, car).expect("board");
        }
        (car, riders)
    }

    fn seat_of(&self, car: APk, p: &Person) -> u8 {
        let mark: SeatMark = self.load(mark_pda(car, p.account));
        mark.seat
    }

    fn step_off_ix(&self, caller: APk, p: &Person, car: APk, seat: u8) -> Instruction {
        let mark: SeatMark = self.load(mark_pda(car, p.account));
        ix(
            accounts::StepOffManySeatMatch {
                caller,
                match_state: car,
                seat_page: page_pda(car, seat / SEATS_PER_PAGE as u8),
                player_account: p.account,
                protections: p.protections(),
                seat_mark: mark_pda(car, p.account),
                mark_payer: mark.payer,
                event_authority: event_authority(),
                program: tesoro_core::ID,
            },
            instruction::StepOffManySeatMatch { seat },
            vec![],
        )
    }

    fn step_off(&mut self, p: &Person, car: APk) -> Result<(), Failed> {
        let i = self.step_off_ix(p.key, p, car, self.seat_of(car, p));
        self.send(&[i], &p.kp, &[])
    }

    fn depart(&mut self, car: APk) -> Result<(), Failed> {
        let i = ix(
            accounts::DepartManySeatMatch {
                game_authority: a(self.game_auth.pubkey()),
                config: config_pda(),
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                match_state: car,
            },
            instruction::DepartManySeatMatch {},
            vec![],
        );
        let auth = self.game_auth.insecure_clone();
        self.send(&[i], &auth, &[])
    }

    /// What a placed result needs: the placed seats' pages, the departure Tournament (and the
    /// latest when it is credited instead), and each placed Player's TXP record and shard.
    fn placed_remaining(&self, car: APk, seats: &[u8], credit_to: u64) -> Vec<AccountMeta> {
        let c = self.car(car).inner;
        let mut rem: Vec<AccountMeta> = Vec::new();
        let add = |m: AccountMeta, rem: &mut Vec<AccountMeta>| {
            if !rem.iter().any(|x| x.pubkey == m.pubkey) {
                rem.push(m);
            }
        };
        for &seat in seats {
            add(w(page_pda(car, seat / SEATS_PER_PAGE as u8)), &mut rem);
        }
        add(r(tournament_pda(c.tournament())), &mut rem);
        if credit_to != c.tournament() {
            add(r(tournament_pda(credit_to)), &mut rem);
        }
        for &seat in seats {
            let player = self.player_at(car, seat);
            add(w(record_pda(credit_to, player)), &mut rem);
            add(w(shard_of(credit_to, player)), &mut rem);
        }
        rem
    }

    fn player_at(&self, car: APk, seat: u8) -> APk {
        let page = self.page(car, seat / SEATS_PER_PAGE as u8);
        APk::new_from_array(page.seats[usize::from(seat) % SEATS_PER_PAGE].player())
    }

    fn settle_car_ix(
        &self,
        car: APk,
        result: ManySeatResult,
        remaining: Vec<AccountMeta>,
    ) -> Instruction {
        ix(
            accounts::SettleManySeatMatch {
                game_authority: a(self.game_auth.pubkey()),
                payer: a(self.game_auth.pubkey()),
                config: config_pda(),
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                match_state: car,
                receipt: receipt_pda(car),
                system_program: anchor_lang::system_program::ID,
                event_authority: event_authority(),
                program: tesoro_core::ID,
            },
            instruction::SettleManySeatMatch { result },
            remaining,
        )
    }

    fn place(&mut self, car: APk, seats: &[u8]) -> Result<(), Failed> {
        let n = self.car(car).inner.tournament();
        self.place_in(car, seats, n)
    }

    fn place_in(&mut self, car: APk, seats: &[u8], credit_to: u64) -> Result<(), Failed> {
        let rem = self.placed_remaining(car, seats, credit_to);
        let i = self.settle_car_ix(
            car,
            ManySeatResult::Placed {
                seats: seats.to_vec(),
            },
            rem,
        );
        let auth = self.game_auth.insecure_clone();
        self.send(&[i], &auth, &[])
    }

    fn settle_refund(&mut self, car: APk) -> Result<(), Failed> {
        let i = self.settle_car_ix(car, ManySeatResult::Refund, vec![]);
        let auth = self.game_auth.insecure_clone();
        self.send(&[i], &auth, &[])
    }

    fn refund_car(&mut self, by: &Keypair, car: APk) -> Result<(), Failed> {
        let i = ix(
            accounts::RefundManySeatMatch {
                caller: a(by.pubkey()),
                payer: a(by.pubkey()),
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                match_state: car,
                receipt: receipt_pda(car),
                system_program: anchor_lang::system_program::ID,
                event_authority: event_authority(),
                program: tesoro_core::ID,
            },
            instruction::RefundManySeatMatch {},
            vec![],
        );
        self.send(&[i], by, &[])
    }

    fn refund_page_ix(&self, car: APk, page: u8, caller: APk) -> Instruction {
        let p = self.page(car, page);
        let mut rem = Vec::new();
        for seat in p.seats.iter().filter(|s| s.state() == SeatState::Seated) {
            let player = APk::new_from_array(seat.player());
            rem.push(w(player));
            if seat.limit_from() != 0 {
                rem.push(w(protections_pda(&player)));
            }
        }
        ix(
            accounts::RefundManySeatPage {
                caller,
                match_state: car,
                seat_page: page_pda(car, page),
                event_authority: event_authority(),
                program: tesoro_core::ID,
            },
            instruction::RefundManySeatPage { page },
            rem,
        )
    }

    fn refund_pages(&mut self, car: APk, by: &Keypair) {
        for page in 0..self.car(car).inner.pages {
            let i = self.refund_page_ix(car, page, a(by.pubkey()));
            self.send(&[i], by, &[]).expect("refund page");
        }
    }

    fn txp_of(&self, n: u64, account: APk) -> u64 {
        self.txp(n, account).map_or(0, |rec| rec.txp)
    }

    fn receipt_kind(&self, car: APk) -> RunKind {
        let rec: SettlementReceipt = self.load(receipt_pda(car));
        rec.receipt.kind
    }
}

fn stranger(env: &mut Env) -> Keypair {
    let k = Keypair::new();
    env.svm.airdrop(&k.pubkey(), 10 * SOL).unwrap();
    k
}

/// Rides `n` riders, the seats `placed` (last off first) placed; returns each rider's TXP.
fn ride(n: usize, placed: &[u8]) -> Vec<u64> {
    let mut env = Env::new();
    let (car, riders) = env.boarded(n, MAX);
    env.depart(car).unwrap();
    env.place(car, placed).unwrap();
    for p in &riders {
        assert_eq!(env.gemas(p), 19 * ONE, "every entry aboard is burned");
    }
    riders.iter().map(|p| env.txp_of(1, p.account)).collect()
}

// ---- the TXP a car gives (ticket 01's vectors) ----

#[test]
fn five_riders_three_off_get_151_62_37_and_every_entry_burns() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(5, MAX);
    assert_eq!(env.car(car).inner.seated, 5);
    env.depart(car).unwrap();
    // Dee (seat 3) last off, then Ben (1), then Cy (2)
    env.place(car, &[3, 1, 2]).unwrap();
    println!(
        "settle_many_seat_match 5 riders, 3 new TXP records: {} CU, {} B",
        env.last_cu, env.last_size
    );
    let txp: Vec<u64> = riders.iter().map(|p| env.txp_of(1, p.account)).collect();
    assert_eq!(txp, vec![0, 62, 37, 151, 0]);
    for p in &riders {
        assert_eq!(env.gemas(p), 19 * ONE);
    }
    let settled = env.events::<ManySeatSettled>();
    assert_eq!(settled.len(), 1);
    assert_eq!(
        (settled[0].aboard, settled[0].kind, settled[0].tournament),
        (5, RunKind::Placed.code(), 1)
    );
    let places: Vec<(u8, APk, u64)> = settled[0]
        .places
        .iter()
        .map(|p| (p.seat, p.player, p.txp))
        .collect();
    assert_eq!(
        places,
        vec![
            (3, riders[3].account, 151),
            (1, riders[1].account, 62),
            (2, riders[2].account, 37)
        ]
    );
    assert_eq!(env.receipt_kind(car), RunKind::Placed);
    assert_eq!(env.car(car).inner.stage(), ManyStage::Closed);
}

#[test]
fn ten_riders_three_off_get_300_125_75() {
    let txp = ride(10, &[9, 0, 4]);
    assert_eq!((txp[9], txp[0], txp[4]), (300, 125, 75));
    assert_eq!(txp.iter().sum::<u64>(), 500, "50 TXP per Gema aboard");
}

#[test]
fn one_jumper_takes_the_whole_budget_and_two_split_seventy_thirty() {
    let txp = ride(5, &[2]);
    assert_eq!(txp, vec![0, 0, 250, 0, 0]);
    let txp = ride(5, &[4, 0]);
    assert_eq!(txp, vec![75, 0, 0, 0, 175]);
}

#[test]
fn an_odd_car_gives_the_rounding_to_the_last_off() {
    // 7 aboard: 350 TXP; 60/25/15 rounds down to 210/87/52, the 1 left to the last off
    let txp = ride(7, &[6, 5, 4]);
    assert_eq!(&txp[4..], &[52, 87, 211]);
    assert_eq!(txp.iter().sum::<u64>(), 350);
}

#[test]
fn a_hundred_riders_fill_ten_pages_and_three_new_records_on_three_shards_settle_in_one_go() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(100, MAX);
    let c = env.car(car).inner;
    assert_eq!((c.seated, c.pages), (100, 10));
    let extra = env.player_with(20 * ONE);
    assert_eq!(
        code(env.board(&extra, car).unwrap_err()),
        te(TesoroError::CarFull)
    );
    // leaves half an hour before Tournament 1 ends, so its result lands past the seal grace
    let t1 = env.tournament(1);
    env.set_time(t1.end - HOUR / 2);
    env.depart(car).unwrap();
    // the largest settle: three placed seats on three pages, each Player on a shard of its own
    // and with no TXP record yet, credited past the seal grace (both Tournaments listed)
    let mut placed: Vec<u8> = Vec::new();
    for page in [9u8, 5, 0] {
        let seat = (0..SEATS_PER_PAGE as u8)
            .map(|slot| page * SEATS_PER_PAGE as u8 + slot)
            .find(|&seat| {
                let shard = shard_index(&env.player_at(car, seat).to_bytes());
                placed
                    .iter()
                    .all(|&q| shard_index(&env.player_at(car, q).to_bytes()) != shard)
            })
            .expect("a seat on a new shard");
        placed.push(seat);
    }
    env.set_time(t1.end);
    env.open_tournament(2).unwrap();
    env.set_time(t1.end + t1.rules.seal_grace_secs);
    let rem = env.placed_remaining(car, &placed, 2);
    assert_eq!(rem.len(), 3 + 2 + 6);
    env.place_in(car, &placed, 2).unwrap();
    println!(
        "settle_many_seat_match 100 riders, 3 pages, 2 Tournaments, 3 new TXP records on 3 new \
         shards: {} CU, {} B",
        env.last_cu, env.last_size
    );
    assert!(env.last_cu < 200_000, "fits the default budget");
    let got: Vec<u64> = placed
        .iter()
        .map(|&seat| env.txp_of(2, env.player_at(car, seat)))
        .collect();
    assert_eq!(got, vec![3_000, 1_250, 750]);
    assert_eq!(
        riders.iter().map(|p| env.txp_of(1, p.account)).sum::<u64>(),
        0
    );
    for p in &riders {
        assert_eq!(env.gemas(p), 19 * ONE);
    }
}

#[test]
fn three_placed_on_the_same_shard_add_to_one_shard() {
    let mut env = Env::new();
    let (car, _) = env.boarded(40, MAX);
    env.depart(car).unwrap();
    let shard = |seat: u8| shard_index(&env.player_at(car, seat).to_bytes());
    let same: Vec<u8> = (0..40u8)
        .flat_map(|x| (0..40u8).map(move |y| (x, y)))
        .find_map(|(x, y)| {
            let s = shard(x);
            let rest: Vec<u8> = (0..40u8)
                .filter(|&q| q != x && q != y && x != y && shard(q) == s && shard(y) == s)
                .take(1)
                .collect();
            rest.first().map(|&z| vec![x, y, z])
        })
        .expect("three riders on one shard among 40");
    env.place(car, &same).unwrap();
    let shard_acct: TxpShard = env.load(shard_of(1, env.player_at(car, same[0])));
    assert_eq!((shard_acct.records, shard_acct.total_txp), (3, 2_000));
}

// ---- the two result shapes ----

#[test]
fn nobody_off_refunds_every_entry_page_by_page_with_no_txp() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(12, MAX);
    env.depart(car).unwrap();
    env.settle_refund(car).unwrap();
    assert_eq!(env.receipt_kind(car), RunKind::ByGame);
    assert_eq!(env.car(car).inner.stage(), ManyStage::Refunding);
    for p in &riders {
        assert_eq!(env.gemas(p), 19 * ONE, "paid back by the pages");
    }
    let anyone = stranger(&mut env);
    let i = env.refund_page_ix(car, 0, a(anyone.pubkey()));
    env.send(&[i], &anyone, &[]).unwrap();
    assert_eq!(env.events::<SeatRefunded>().len(), 10);
    assert_eq!(env.car(car).inner.stage(), ManyStage::Refunding);
    // a page paid once is not paid again
    let i = env.refund_page_ix(car, 0, a(anyone.pubkey()));
    assert_eq!(
        code(env.send(&[i], &anyone, &[]).unwrap_err()),
        te(TesoroError::NothingToRefund)
    );
    let i = env.refund_page_ix(car, 1, a(anyone.pubkey()));
    env.send(&[i], &anyone, &[]).unwrap();
    assert_eq!(env.car(car).inner.stage(), ManyStage::Closed);
    for p in &riders {
        assert_eq!(env.gemas(p), 20 * ONE);
        assert!(env.txp(1, p.account).is_none());
    }
}

#[test]
fn a_result_names_one_to_three_distinct_seated_seats() {
    let mut env = Env::new();
    let (car, _) = env.boarded(5, MAX);
    env.depart(car).unwrap();
    for bad in [vec![], vec![1, 1], vec![0, 1, 2, 3], vec![MAX]] {
        let i = env.settle_car_ix(car, ManySeatResult::Placed { seats: bad }, vec![]);
        let auth = env.game_auth.insecure_clone();
        assert_eq!(
            code(env.send(&[i], &auth, &[]).unwrap_err()),
            te(TesoroError::BadResult)
        );
    }
    // seat 7 is on the page but nobody sits there
    let rem = vec![
        w(page_pda(car, 0)),
        r(tournament_pda(1)),
        w(record_pda(1, APk::default())),
        w(shard_of(1, APk::default())),
    ];
    let i = env.settle_car_ix(car, ManySeatResult::Placed { seats: vec![7] }, rem);
    let auth = env.game_auth.insecure_clone();
    assert_eq!(
        code(env.send(&[i], &auth, &[]).unwrap_err()),
        te(TesoroError::BadResult)
    );
}

#[test]
fn the_result_lands_once_and_no_refund_follows_it() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(5, MAX);
    env.depart(car).unwrap();
    env.place(car, &[0, 1, 2]).unwrap();
    // the car is Closed: no second result and no refund
    assert_eq!(
        code(env.place(car, &[0, 1, 2]).unwrap_err()),
        te(TesoroError::InvalidStage)
    );
    assert_eq!(
        code(env.settle_refund(car).unwrap_err()),
        te(TesoroError::InvalidStage)
    );
    let auth = env.game_auth.insecure_clone();
    assert_eq!(
        code(env.refund_car(&auth, car).unwrap_err()),
        te(TesoroError::InvalidStage)
    );
    assert_eq!(env.txp_of(1, riders[0].account), 151);
}

#[test]
fn only_the_games_settle_authority_departs_and_settles() {
    let mut env = Env::new();
    let (car, _) = env.boarded(5, MAX);
    let other = stranger(&mut env);
    let mut depart = ix(
        accounts::DepartManySeatMatch {
            game_authority: a(other.pubkey()),
            config: config_pda(),
            game_record: game_record(GAME),
            game_program: GAME,
            program_data: a(program_data_address(s(GAME))),
            match_state: car,
        },
        instruction::DepartManySeatMatch {},
        vec![],
    );
    assert_eq!(
        code(env.send(&[depart.clone()], &other, &[]).unwrap_err()),
        te(TesoroError::Unauthorized)
    );
    depart.accounts[0].pubkey = env.game_auth.pubkey();
    let auth = env.game_auth.insecure_clone();
    env.send(&[depart], &auth, &[]).unwrap();
    let mut i = env.settle_car_ix(car, ManySeatResult::Refund, vec![]);
    i.accounts[0].pubkey = other.pubkey();
    i.accounts[1].pubkey = other.pubkey();
    assert_eq!(
        code(env.send(&[i], &other, &[]).unwrap_err()),
        te(TesoroError::Unauthorized)
    );
}

// ---- boarding ----

#[test]
fn a_step_off_before_departure_gives_the_entry_back_and_frees_the_seat() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(6, MAX);
    let ben = &riders[1];
    env.step_off(ben, car).unwrap();
    assert_eq!(env.gemas(ben), 20 * ONE);
    assert!(!env.exists(mark_pda(car, ben.account)));
    assert_eq!(env.car(car).inner.seated, 5);
    assert_eq!(
        env.page(car, 0).seats[1].state(),
        SeatState::Empty,
        "Ben's seat is free again"
    );
    // an outsider cannot step Cy off
    let (cy, dee) = (&riders[2], &riders[3]);
    let i = env.step_off_ix(dee.key, cy, car, env.seat_of(car, cy));
    assert_eq!(
        code(env.send(&[i], &dee.kp, &[]).unwrap_err()),
        te(TesoroError::Unauthorized)
    );
    // the budget counts the seats aboard at departure: 5 Gemas, 250 TXP
    env.depart(car).unwrap();
    assert_eq!(
        code(env.step_off(cy, car).unwrap_err()),
        te(TesoroError::InvalidStage),
        "no step-off once the car left"
    );
    env.place(car, &[3, 2, 0]).unwrap();
    assert_eq!(
        [3, 2, 0].map(|i| env.txp_of(1, riders[i].account)),
        [151, 62, 37]
    );
    assert_eq!(env.gemas(ben), 20 * ONE);
}

#[test]
fn one_seat_per_account_at_the_cars_entry_and_none_on_a_break() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(2, MAX);
    assert_eq!(
        code(env.board(&riders[0], car).unwrap_err()),
        ALREADY_IN_USE,
        "Ana's seat mark exists"
    );
    let ben = env.player_with(20 * ONE);
    let i = env.board_ix(&ben, car, 0, 5 * ONE);
    assert_eq!(
        code(env.send(&[i], &ben.kp, &[]).unwrap_err()),
        te(TesoroError::TermsMismatch)
    );
    let poor = env.player_with(0);
    assert_eq!(
        code(env.board(&poor, car).unwrap_err()),
        te(TesoroError::NotEnoughGemas)
    );
    env.set_break(&ben, 1);
    assert_eq!(
        code(env.board(&ben, car).unwrap_err()),
        ce(CoreError::OnBreak)
    );
    let (i, _) = env.open_car_ix(&riders[0], 2 * ONE, MAX);
    let auth = env.game_auth.insecure_clone();
    assert_eq!(
        code(env.send(&[i], &riders[0].kp, &[&auth]).unwrap_err()),
        te(TesoroError::InvalidEntry),
        "a car's entry is a ladder size"
    );
}

#[test]
fn a_full_car_departs_and_a_car_below_the_minimum_does_not() {
    let mut env = Env::new();
    let (car, _) = env.boarded(1, 3);
    assert_eq!(
        code(env.depart(car).unwrap_err()),
        te(TesoroError::BelowMinimum)
    );
    for _ in 0..2 {
        let p = env.player_with(20 * ONE);
        env.board(&p, car).unwrap();
    }
    let late = env.player_with(20 * ONE);
    assert_eq!(
        code(env.board(&late, car).unwrap_err()),
        te(TesoroError::CarFull)
    );
    env.depart(car).unwrap();
    let c = env.car(car).inner;
    assert_eq!(
        (c.stage(), c.aboard, c.tournament()),
        (ManyStage::Departed, 3, 1)
    );
    assert_eq!(c.refund_after(), T0 + REFUND_AFTER_SECS);
}

// ---- refunds ----

#[test]
fn an_outsider_refunds_a_departed_car_only_from_its_refund_time_and_the_result_then_fails() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(5, MAX);
    env.depart(car).unwrap();
    let after = env.car(car).inner.refund_after();
    let anyone = stranger(&mut env);
    env.set_time(after - 1);
    assert_eq!(
        code(env.refund_car(&anyone, car).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    env.set_time(after);
    assert_eq!(
        code(env.place(car, &[0]).unwrap_err()),
        te(TesoroError::Expired),
        "no result from the refund time on"
    );
    env.refund_car(&anyone, car).unwrap();
    assert_eq!(env.receipt_kind(car), RunKind::Abandoned);
    env.refund_pages(car, &anyone);
    for p in &riders {
        assert_eq!(env.gemas(p), 20 * ONE);
    }
    assert_eq!(env.car(car).inner.stage(), ManyStage::Closed);
}

#[test]
fn a_second_before_the_refund_time_the_result_still_lands_and_the_refund_then_fails() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(5, MAX);
    env.depart(car).unwrap();
    let after = env.car(car).inner.refund_after();
    env.set_time(after - 1);
    env.place(car, &[4]).unwrap();
    assert_eq!(env.txp_of(1, riders[4].account), 250);
    env.set_time(after);
    let anyone = stranger(&mut env);
    assert_eq!(
        code(env.refund_car(&anyone, car).unwrap_err()),
        te(TesoroError::InvalidStage)
    );
}

#[test]
fn an_unplayed_refund_releases_the_entry_limit_and_a_placed_ride_does_not() {
    let mut env = Env::new();
    let ana = env.player_with(20 * ONE);
    env.set_entry_limit(&ana, 2 * ONE);
    let others: Vec<Person> = (0..4).map(|_| env.player_with(20 * ONE)).collect();
    let fill = |env: &mut Env, car: APk| {
        for p in &others {
            env.board(p, car).unwrap();
        }
    };
    // played and placed: Ana's entry stays counted
    let car = env.open_car(&ana, MAX);
    env.board(&ana, car).unwrap();
    fill(&mut env, car);
    env.depart(car).unwrap();
    env.place(car, &[1]).unwrap();
    // refunded unplayed: counted then released, so Ana can board twice more
    let car = env.open_car(&ana, MAX);
    env.board(&ana, car).unwrap();
    let third = env.open_car(&others[0], MAX);
    assert_eq!(
        code(env.board(&ana, third).unwrap_err()),
        ce(CoreError::EntryLimitReached),
        "2 Gemas counted"
    );
    let auth = env.game_auth.insecure_clone();
    env.refund_car(&auth, car).unwrap();
    env.refund_pages(car, &auth);
    let car = env.open_car(&others[1], MAX);
    env.board(&ana, car).unwrap();
}

#[test]
fn a_boarding_car_is_refunded_by_anyone_once_boarding_ends() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(1, MAX);
    let c = env.car(car).inner;
    assert_eq!(c.deadline_abs(), T0 + MAX_MATCH_LIFETIME_SECS);
    let ends = c.boarding_ends();
    assert_eq!(ends, c.deadline_abs() - BOARDING_MARGIN_SECS);
    let anyone = stranger(&mut env);
    let late = env.player_with(20 * ONE);
    env.set_time(ends - 1);
    assert_eq!(
        code(env.refund_car(&anyone, car).unwrap_err()),
        te(TesoroError::NotExpired)
    );
    env.set_time(ends);
    assert_eq!(
        code(env.board(&late, car).unwrap_err()),
        te(TesoroError::BoardingOver)
    );
    env.refund_car(&anyone, car).unwrap();
    assert_eq!(env.receipt_kind(car), RunKind::Abandoned);
    env.refund_pages(car, &anyone);
    assert_eq!(env.gemas(&riders[0]), 20 * ONE);
}

#[test]
fn after_a_game_upgrade_only_a_refund_ends_the_car_and_anyone_may_ask_at_once() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(5, MAX);
    env.depart(car).unwrap();
    env.upgrade_game();
    assert_eq!(
        code(env.place(car, &[0]).unwrap_err()),
        te(TesoroError::GameUpgraded)
    );
    let anyone = stranger(&mut env);
    env.refund_car(&anyone, car).unwrap();
    assert_eq!(env.receipt_kind(car), RunKind::GameUpgraded);
    env.refund_pages(car, &anyone);
    assert_eq!(env.gemas(&riders[4]), 20 * ONE);
}

// ---- closing ----

#[test]
fn a_finished_car_its_pages_and_marks_close_back_to_their_payers() {
    let mut env = Env::new();
    let (car, riders) = env.boarded(11, MAX);
    let anyone = stranger(&mut env);
    let close_car = || {
        ix(
            accounts::CloseManySeatMatch {
                caller: a(anyone.pubkey()),
                match_state: car,
                payer: riders[0].key,
            },
            instruction::CloseManySeatMatch {},
            vec![],
        )
    };
    let close_page = |page: u8, payer: APk| {
        ix(
            accounts::CloseSeatPage {
                caller: a(anyone.pubkey()),
                car,
                seat_page: page_pda(car, page),
                payer,
            },
            instruction::CloseSeatPage { page },
            vec![],
        )
    };
    let close_mark = |p: &Person| {
        ix(
            accounts::CloseSeatMark {
                caller: a(anyone.pubkey()),
                car,
                seat_mark: mark_pda(car, p.account),
                payer: p.key,
            },
            instruction::CloseSeatMark {},
            vec![],
        )
    };
    env.depart(car).unwrap();
    let i = close_car();
    assert_eq!(
        code(env.send(&[i], &anyone, &[]).unwrap_err()),
        te(TesoroError::CarNotFinished)
    );
    let i = close_page(0, riders[0].key);
    assert_eq!(
        code(env.send(&[i], &anyone, &[]).unwrap_err()),
        te(TesoroError::CarNotFinished)
    );
    env.place(car, &[0, 1, 2]).unwrap();
    // a page closes to the one who paid it, not to anyone else
    let i = close_page(1, a(anyone.pubkey()));
    assert_eq!(
        code(env.send(&[i], &anyone, &[]).unwrap_err()),
        te(TesoroError::InvalidAccount)
    );
    let before = env.lamports(riders[10].key);
    let page_rent = env.lamports(page_pda(car, 1));
    let i = close_page(1, riders[10].key);
    env.send(&[i], &anyone, &[]).unwrap();
    assert_eq!(env.lamports(riders[10].key), before + page_rent);
    let mark_rent = env.lamports(mark_pda(car, riders[3].account));
    let before = env.lamports(riders[3].key);
    let i = close_mark(&riders[3]);
    env.send(&[i], &anyone, &[]).unwrap();
    assert_eq!(env.lamports(riders[3].key), before + mark_rent);
    let car_rent = env.lamports(car);
    let before = env.lamports(riders[0].key);
    let i = close_car();
    env.send(&[i], &anyone, &[]).unwrap();
    assert_eq!(env.lamports(riders[0].key), before + car_rent);
    // once the car is gone its pages and marks still close
    let i = close_page(0, riders[0].key);
    env.send(&[i], &anyone, &[]).unwrap();
    let i = close_mark(&riders[4]);
    env.send(&[i], &anyone, &[]).unwrap();
    assert!(!env.exists(page_pda(car, 0)) && !env.exists(mark_pda(car, riders[4].account)));
}
