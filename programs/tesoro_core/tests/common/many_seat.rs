//! Many-seat Matches (cars): the test Game's settle authority signs directly, as Railcar's
//! authority PDA does by CPI.

use super::*;
use anchor_lang::prelude::Pubkey as APk;
use litesvm::types::FailedTransactionMetadata as Failed;
use solana_sdk::instruction::{AccountMeta, Instruction};
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use tesoro_core::instructions::many_seat::ManySeatResult;
use tesoro_core::ledger::lifecycle::RunKind;
use tesoro_core::ledger::many_seat::{SeatState, SEATS_PER_PAGE};
use tesoro_core::ledger::RAILCAR_ENTRY;
use tesoro_core::{accounts, instruction};

pub const MIN: u8 = 2;
pub const MAX: u8 = 100;

pub fn page_pda(car: APk, page: u8) -> APk {
    seat_page_pda(&car, page).0
}
pub fn mark_pda(car: APk, account: APk) -> APk {
    seat_mark_pda(&car, &account).0
}

impl Env {
    pub fn car(&self, car: APk) -> ManySeatMatch {
        let d = self.svm.get_account(&s(car)).expect("car").data;
        *bytemuck::from_bytes::<ManySeatMatch>(&d[DISC..ManySeatMatch::SPACE])
    }

    pub fn page(&self, car: APk, page: u8) -> SeatPage {
        let d = self
            .svm
            .get_account(&s(page_pda(car, page)))
            .expect("page")
            .data;
        *bytemuck::from_bytes::<SeatPage>(&d[DISC..SeatPage::SPACE])
    }

    pub fn open_car_ix(&self, opener: &Person, entry: u64, max: u8) -> (Instruction, APk) {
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

    pub fn open_car(&mut self, opener: &Person, max: u8) -> APk {
        let (i, car) = self.open_car_ix(opener, RAILCAR_ENTRY, max);
        let auth = self.game_auth.insecure_clone();
        self.send(&[i], &opener.kp, &[&auth]).expect("open car");
        car
    }

    /// The first page with an empty seat, or the next page to create.
    pub fn page_with_room(&self, car: APk) -> u8 {
        let c = self.car(car).inner;
        (0..c.pages)
            .find(|&i| {
                self.page(car, i).seats[..c.page_slots(i)]
                    .iter()
                    .any(|seat| seat.state() == SeatState::Empty)
            })
            .unwrap_or(c.pages)
    }

    pub fn board_ix(&self, p: &Person, car: APk, page: u8, entry: u64) -> Instruction {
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

    pub fn board(&mut self, p: &Person, car: APk) -> Result<(), Failed> {
        let i = self.board_ix(p, car, self.page_with_room(car), RAILCAR_ENTRY);
        self.send(&[i], &p.kp, &[])
    }

    /// `n` riders with 20 Gemas each, all aboard a fresh car opened by the first.
    pub fn boarded(&mut self, n: usize, max: u8) -> (APk, Vec<Person>) {
        let riders: Vec<Person> = (0..n).map(|_| self.player_with(20 * ONE)).collect();
        let car = self.open_car(&riders[0], max);
        for p in &riders {
            self.board(p, car).expect("board");
        }
        (car, riders)
    }

    pub fn seat_of(&self, car: APk, p: &Person) -> u8 {
        let mark: SeatMark = self.load(mark_pda(car, p.account));
        mark.seat
    }

    pub fn step_off_ix(&self, caller: APk, p: &Person, car: APk, seat: u8) -> Instruction {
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

    pub fn step_off(&mut self, p: &Person, car: APk) -> Result<(), Failed> {
        let i = self.step_off_ix(p.key, p, car, self.seat_of(car, p));
        self.send(&[i], &p.kp, &[])
    }

    pub fn depart(&mut self, car: APk) -> Result<(), Failed> {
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
    pub fn placed_remaining(&self, car: APk, seats: &[u8], credit_to: u64) -> Vec<AccountMeta> {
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

    pub fn player_at(&self, car: APk, seat: u8) -> APk {
        let page = self.page(car, seat / SEATS_PER_PAGE as u8);
        APk::new_from_array(page.seats[usize::from(seat) % SEATS_PER_PAGE].player())
    }

    pub fn settle_car_ix(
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

    pub fn place(&mut self, car: APk, seats: &[u8]) -> Result<(), Failed> {
        let n = self.car(car).inner.tournament();
        self.place_in(car, seats, n)
    }

    pub fn place_in(&mut self, car: APk, seats: &[u8], credit_to: u64) -> Result<(), Failed> {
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

    pub fn settle_refund(&mut self, car: APk) -> Result<(), Failed> {
        let i = self.settle_car_ix(car, ManySeatResult::Refund, vec![]);
        let auth = self.game_auth.insecure_clone();
        self.send(&[i], &auth, &[])
    }

    pub fn refund_car(&mut self, by: &Keypair, car: APk) -> Result<(), Failed> {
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

    pub fn refund_page_ix(&self, car: APk, page: u8, caller: APk) -> Instruction {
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

    pub fn refund_pages(&mut self, car: APk, by: &Keypair) {
        for page in 0..self.car(car).inner.pages {
            let i = self.refund_page_ix(car, page, a(by.pubkey()));
            self.send(&[i], by, &[]).expect("refund page");
        }
    }

    pub fn txp_of(&self, n: u64, account: APk) -> u64 {
        self.txp(n, account).map_or(0, |rec| rec.txp)
    }

    pub fn receipt_kind(&self, car: APk) -> RunKind {
        let rec: SettlementReceipt = self.load(receipt_pda(car));
        rec.receipt.kind
    }
}
