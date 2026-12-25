//! LiteSVM: the real railcar and tesoro_core programs (`pnpm build:programs` first), driven the
//! way Players' pages drive a ride: board through core, `check_departure`, `start_ride`, the VRF
//! callback, signals and Jumps, `finalize`, then (for a refund) core's paid pages. Checks what
//! Accounts end up holding, the public Table and what is refused.
//!
//! LiteSVM has no delegation, permission, ephemeral-account or VRF programs. A stub accepting
//! any instruction stands at the magic, permission and VRF program addresses (so the commit and
//! the VRF request run to their end), the Vault is written as `init_vault` would create it, and
//! base's view of a delegated Table is the bytes the last commit sent, owned by the delegation
//! program (as Block Burst's table tests do).
#![allow(clippy::result_large_err)]
#![allow(dead_code)]

use anchor_lang::prelude::Pubkey as APk;
use anchor_lang::{
    AccountDeserialize, AccountSerialize, AnchorDeserialize, Discriminator, InstructionData,
    ToAccountMetas,
};
use litesvm::LiteSVM;
use railcar::state::{
    BrakeSeat, Table, Vault, AUTHORITY_SEED, COUNTDOWN_SECS, NO_SEAT, OUTCOME_PLACED,
    OUTCOME_REFUND, PHASE_DRAWING, PHASE_OVER, PHASE_RIDING, SPONSOR_SEED, TELL_BOLT, TELL_SPARKS,
};
use solana_sdk::account::Account;
use solana_sdk::clock::Clock;
use solana_sdk::instruction::{AccountMeta, Instruction};
use solana_sdk::pubkey::Pubkey as Pk;
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use solana_sdk::transaction::Transaction;
use std::collections::HashMap;
use tesoro_core::ledger::many_seat::{ManyStage, SeatState, SEATS_PER_PAGE};
use tesoro_core::ledger::RAILCAR_ENTRY;
use tesoro_core::state::*;

#[path = "../../tesoro_core/tests/common/flow.rs"]
mod flow;

type Failed = litesvm::types::FailedTransactionMetadata;

const SOL: u64 = 1_000_000_000;
const T0: i64 = 1_000_000;
/// The rollup slot at `T0`; slots follow the clock at the healthy rate.
const SLOT0: u64 = 5_000_000;
const SPS: u64 = railcar::state::SLOTS_PER_SEC;

fn a(p: Pk) -> APk {
    APk::new_from_array(p.to_bytes())
}
fn s(p: APk) -> Pk {
    Pk::new_from_array(p.to_bytes())
}
fn tpda(seeds: &[&[u8]]) -> APk {
    APk::find_program_address(seeds, &tesoro_core::ID).0
}
fn rpda(seeds: &[&[u8]]) -> APk {
    APk::find_program_address(seeds, &railcar::ID).0
}
fn sdk_key(p: ephemeral_rollups_sdk::compat::Pubkey) -> APk {
    APk::new_from_array(p.to_bytes())
}
fn program_data() -> APk {
    flow::program_data(railcar::ID)
}
fn game_record() -> APk {
    flow::game_record(railcar::ID)
}
fn authority() -> APk {
    rpda(&[AUTHORITY_SEED])
}
fn config_addr() -> APk {
    rpda(&[railcar::state::CONFIG_SEED])
}
fn sponsor_addr() -> APk {
    rpda(&[SPONSOR_SEED])
}
fn vault_addr(table: APk) -> APk {
    railcar::vault_address(&table).0
}
/// What every rider starts with.
const START_GEMAS: u64 = 20 * flow::ONE_GEMA;

fn receipt(m: APk) -> APk {
    flow::receipt_of(m)
}
fn page_pda(m: APk, page: u8) -> APk {
    seat_page_pda(&m, page).0
}
fn mark_pda(m: APk, account: APk) -> APk {
    seat_mark_pda(&m, &account).0
}
fn dlp() -> APk {
    sdk_key(ephemeral_rollups_sdk::id())
}

fn cu_limit(units: u32) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(&units.to_le_bytes());
    Instruction {
        program_id: s(APk::from_str_const(
            "ComputeBudget111111111111111111111111111111",
        )),
        accounts: vec![],
        data,
    }
}

fn ix(
    program: APk,
    accounts: impl ToAccountMetas,
    data: impl InstructionData,
    remaining: Vec<AccountMeta>,
) -> Instruction {
    let mut metas: Vec<AccountMeta> = accounts
        .to_account_metas(None)
        .into_iter()
        .map(|m| AccountMeta {
            pubkey: s(m.pubkey),
            is_signer: m.is_signer,
            is_writable: m.is_writable,
        })
        .collect();
    metas.extend(remaining);
    Instruction {
        program_id: s(program),
        accounts: metas,
        data: data.data(),
    }
}

fn rem(k: APk) -> AccountMeta {
    AccountMeta::new(s(k), false)
}

fn code(err: &Failed) -> u32 {
    use solana_sdk::instruction::InstructionError;
    use solana_sdk::transaction::TransactionError;
    match &err.err {
        TransactionError::InstructionError(_, InstructionError::Custom(c)) => *c,
        other => panic!("unexpected error {other:?}\n{:#?}", err.meta.logs),
    }
}

fn rcode(e: railcar::RailcarError) -> u32 {
    anchor_lang::error::ERROR_CODE_OFFSET + e as u32
}

/// Makes `key` the upgrade authority of the program loaded into `svm` and returns the hash
/// tesoro_core approves: SHA-256 of the executable without trailing zeros.
fn control_program(svm: &mut LiteSVM, key: APk) -> [u8; 32] {
    let pd = s(program_data());
    let mut acct = svm.get_account(&pd).expect("program data");
    acct.data[12] = 1;
    acct.data[13..45].copy_from_slice(key.as_ref());
    let code = &acct.data[45..];
    let end = code.iter().rposition(|b| *b != 0).map_or(0, |i| i + 1);
    let hash = solana_sdk::hash::hash(&code[..end]).to_bytes();
    svm.set_account(pd, acct).expect("set program data");
    hash
}

struct Person {
    kp: Keypair,
    key: APk,
    account: APk,
}

fn dup(p: &Person) -> Person {
    Person {
        kp: p.kp.insecure_clone(),
        key: p.key,
        account: p.account,
    }
}

/// A car as the tests hold it.
#[derive(Clone, Copy, Debug)]
struct Car {
    no: u64,
    key: APk,
    tesoro: APk,
    table: APk,
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    oracle: Keypair,
    ctl: Keypair,
    operator: Keypair,
    /// What base last saw of each Table (the committed bytes).
    committed: HashMap<APk, Vec<u8>>,
    /// Keys come from fixed seeds, so PDA bump searches (and compute units) repeat run to run.
    keys: u8,
    /// Seat keys Players board with (by core Account); a Player not here boards with the wallet.
    seat_keys: HashMap<APk, Keypair>,
    now: i64,
    slot: u64,
    last_cu: u64,
    /// Bytes of the last transaction sent (signatures included).
    last_size: usize,
    last_logs: Vec<String>,
    /// Inner instruction data of the last transaction that landed (the event CPIs among them).
    last_events: Vec<Vec<u8>>,
    /// Every event CPI since the last `clear`.
    all_events: Vec<Vec<u8>>,
}

impl Env {
    fn send(
        &mut self,
        ixs: &[Instruction],
        payer: &Keypair,
        extra: &[&Keypair],
    ) -> Result<(), Failed> {
        self.svm.expire_blockhash();
        let mut signers: Vec<&Keypair> = vec![payer];
        signers.extend_from_slice(extra);
        let tx = Transaction::new_signed_with_payer(
            ixs,
            Some(&payer.pubkey()),
            &signers,
            self.svm.latest_blockhash(),
        );
        self.last_size = tx.message.serialize().len() + 1 + 64 * tx.signatures.len();
        let r = self.svm.send_transaction(tx);
        self.finish(r)
    }

    fn finish(&mut self, r: litesvm::types::TransactionResult) -> Result<(), Failed> {
        match r {
            Ok(meta) => {
                self.last_cu = meta.compute_units_consumed;
                self.last_events = meta
                    .inner_instructions
                    .iter()
                    .flatten()
                    .map(|i| i.instruction.data.clone())
                    .collect();
                self.all_events.extend(self.last_events.iter().cloned());
                self.last_logs = meta.logs;
                Ok(())
            }
            Err(e) => {
                self.last_cu = e.meta.compute_units_consumed;
                self.last_logs = e.meta.logs.clone();
                self.last_events = vec![];
                Err(e)
            }
        }
    }

    /// A v0 transaction whose lookup table holds every non-signer account.
    fn send_v0(&mut self, ixs: &[Instruction], payer: &Keypair) -> Result<(), Failed> {
        use solana_sdk::message::{v0, AddressLookupTableAccount, VersionedMessage};
        use solana_sdk::transaction::VersionedTransaction;
        let table: Vec<Pk> = ixs
            .iter()
            .flat_map(|i| i.accounts.iter())
            .filter(|m| !m.is_signer)
            .map(|m| m.pubkey)
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        // random, not `Pk::new_unique`: that counter runs apart from `APk::new_unique`'s
        let alt_key = Keypair::new().pubkey();
        let mut data = vec![0u8; 56];
        data[0..4].copy_from_slice(&1u32.to_le_bytes());
        data[4..12].copy_from_slice(&u64::MAX.to_le_bytes());
        for k in &table {
            data.extend_from_slice(k.as_ref());
        }
        self.svm
            .set_account(
                alt_key,
                Account {
                    lamports: 10 * SOL,
                    data,
                    owner: "AddressLookupTab1e1111111111111111111111111"
                        .parse()
                        .expect("alt program"),
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .expect("lookup table");
        self.svm.expire_blockhash();
        let alt = AddressLookupTableAccount {
            key: alt_key,
            addresses: table,
        };
        let msg =
            v0::Message::try_compile(&payer.pubkey(), ixs, &[alt], self.svm.latest_blockhash())
                .expect("compile v0");
        let tx =
            VersionedTransaction::try_new(VersionedMessage::V0(msg), &[payer]).expect("sign v0");
        self.last_size = tx.message.serialize().len() + 1 + 64 * tx.signatures.len();
        let r = self.svm.send_transaction(tx);
        self.finish(r)
    }

    /// Wall-clock time; the rollup slot follows at the healthy rate.
    fn set_time(&mut self, t: i64) {
        self.set_clock(SLOT0 + (t - T0).max(0) as u64 * SPS, t);
    }

    /// An exact rollup slot; the clock follows.
    fn set_slot(&mut self, slot: u64) {
        self.set_clock(slot, T0 + ((slot - SLOT0) / SPS) as i64);
    }

    fn set_clock(&mut self, slot: u64, ts: i64) {
        self.now = ts;
        self.slot = slot;
        self.svm.set_sysvar(&Clock {
            slot,
            unix_timestamp: ts,
            ..Clock::default()
        });
    }

    fn load<T: AccountDeserialize>(&self, k: APk) -> T {
        flow::load(&self.svm, k)
    }

    fn put<T: AccountSerialize>(&mut self, k: APk, value: &T, owner: APk) {
        let mut data = Vec::new();
        value.try_serialize(&mut data).expect("serialize");
        let lamports = self
            .svm
            .get_account(&s(k))
            .map_or(SOL, |acct| acct.lamports);
        self.svm
            .set_account(
                s(k),
                Account {
                    lamports,
                    data,
                    owner: s(owner),
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .expect("set account");
    }

    fn next_key(&mut self) -> Keypair {
        self.keys = self.keys.checked_add(1).expect("fewer than 250 keys");
        Keypair::new_from_array([self.keys; 32])
    }

    /// A Player with a Tesoro Account and 20 Gemas.
    fn rider(&mut self) -> Person {
        let kp = self.next_key();
        self.rider_from(kp)
    }

    /// A rider with this wallet.
    fn rider_from(&mut self, kp: Keypair) -> Person {
        self.svm.airdrop(&kp.pubkey(), 100 * SOL).expect("airdrop");
        let account = flow::create_account(&mut self.svm, &kp);
        flow::buy_gemas(&mut self.svm, &kp, START_GEMAS);
        Person {
            key: a(kp.pubkey()),
            kp,
            account,
        }
    }

    /// Playable Gemas.
    fn gemas(&self, p: &Person) -> u64 {
        flow::gemas(&self.svm, p.account)
    }

    /// The TXP `p` holds in Tournament 1 (0 without a record).
    fn txp(&self, p: &Person) -> u64 {
        flow::txp(&self.svm, 1, p.account)
    }

    /// Core with Railcar registered with its authority PDA and Listed; Railcar configured with
    /// `tables` Tables, a Sponsor, and every Table created, "delegated" and given its Vault.
    fn new(tables: u16) -> Self {
        let mut svm = LiteSVM::new().with_sigverify(false);
        litesvm_magic_stub::install(&mut svm);
        litesvm_magic_stub::install_at(
            &mut svm,
            s(sdk_key(ephemeral_rollups_sdk::vrf::consts::VRF_PROGRAM_ID)),
        );
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/");
        for (id, file) in [
            (tesoro_core::ID, "tesoro_core.so"),
            (railcar::ID, "railcar.so"),
        ] {
            let path = format!("{root}{file}");
            assert!(
                std::path::Path::new(&path).exists(),
                "build the programs first: pnpm build:programs"
            );
            svm.add_program_from_file(s(id), path)
                .expect("load program");
        }
        let mut env = Self {
            svm,
            admin: Keypair::new_from_array([251; 32]),
            oracle: Keypair::new_from_array([252; 32]),
            ctl: Keypair::new_from_array([253; 32]),
            operator: Keypair::new_from_array([254; 32]),
            committed: HashMap::new(),
            keys: 0,
            seat_keys: HashMap::new(),
            now: T0,
            slot: SLOT0,
            last_cu: 0,
            last_size: 0,
            last_logs: vec![],
            last_events: vec![],
            all_events: vec![],
        };
        for k in [&env.admin, &env.oracle, &env.ctl, &env.operator] {
            env.svm.airdrop(&k.pubkey(), 1_000 * SOL).expect("airdrop");
        }
        env.set_time(T0);
        let admin = env.admin.insecure_clone();
        flow::init_core(&mut env.svm, &admin);
        let ctl = env.ctl.insecure_clone();
        let hash = control_program(&mut env.svm, a(ctl.pubkey()));
        let register = ix(
            tesoro_core::ID,
            tesoro_core::accounts::RegisterGame {
                payer: a(admin.pubkey()),
                control: a(ctl.pubkey()),
                game_program: railcar::ID,
                program_data: program_data(),
                game_record: game_record(),
                system_program: anchor_lang::system_program::ID,
            },
            tesoro_core::instruction::RegisterGame {
                settle_authority: authority(),
            },
            vec![],
        );
        env.send(&[register], &admin, &[&ctl])
            .expect("register game");
        let list = ix(
            tesoro_core::ID,
            tesoro_core::accounts::ListGame {
                admin: a(admin.pubkey()),
                config: tpda(&[V2, CONFIG_SEED]),
                game_record: game_record(),
                game_program: railcar::ID,
                program_data: program_data(),
            },
            tesoro_core::instruction::ListGame {
                listed_until: 4_000_000_000,
                approved_hash: hash,
            },
            vec![],
        );
        env.send(&[cu_limit(1_400_000), list], &admin, &[])
            .expect("list game");

        env.set_config(a(env.operator.pubkey()), tables)
            .expect("set config");
        let op = env.operator.insecure_clone();
        let sponsor = ix(
            railcar::ID,
            railcar::accounts::CreateSponsor {
                operator: a(op.pubkey()),
                config: config_addr(),
                sponsor: sponsor_addr(),
                system_program: anchor_lang::system_program::ID,
            },
            railcar::instruction::CreateSponsor { lamports: SOL },
            vec![],
        );
        env.send(&[sponsor], &op, &[]).expect("create sponsor");
        for index in 0..tables {
            env.create_table(index).expect("create table");
            env.init_vault_standin(index);
            env.delegate_standin(railcar::table_address(index));
        }
        env
    }

    fn set_config(&mut self, operator: APk, tables: u16) -> Result<(), Failed> {
        let ctl = self.ctl.insecure_clone();
        let i = ix(
            railcar::ID,
            railcar::accounts::SetConfig {
                authority: a(ctl.pubkey()),
                config: config_addr(),
                program: railcar::ID,
                program_data: program_data(),
                system_program: anchor_lang::system_program::ID,
            },
            railcar::instruction::SetConfig { operator, tables },
            vec![],
        );
        self.send(&[i], &ctl, &[])
    }

    fn create_table(&mut self, index: u16) -> Result<(), Failed> {
        let op = self.operator.insecure_clone();
        let i = ix(
            railcar::ID,
            railcar::accounts::CreateTable {
                operator: a(op.pubkey()),
                config: config_addr(),
                table: railcar::table_address(index),
                system_program: anchor_lang::system_program::ID,
            },
            railcar::instruction::CreateTable { index },
            vec![],
        );
        self.send(&[i], &op, &[])
    }

    /// Stands in for `init_vault`, whose ephemeral-account and permission CPIs need MagicBlock:
    /// the Vault exists, blank, and the Table says so.
    fn init_vault_standin(&mut self, index: u16) {
        let table = railcar::table_address(index);
        let (vault, bump) = railcar::vault_address(&table);
        self.put(vault, &Vault::blank(bump, table), railcar::ID);
        self.patch_table(table, |t| t.vault_ready = 1);
    }

    /// Stands in for `delegate_table`: base keeps the fresh Table as its committed copy.
    fn delegate_standin(&mut self, table: APk) {
        let acct = self.svm.get_account(&s(table)).expect("table");
        self.committed.insert(table, acct.data);
    }

    /// What a real commit sends: base now holds the Table as the rollup has it.
    fn commit_standin(&mut self, table: APk) {
        self.delegate_standin(table);
    }

    fn table(&self, table: APk) -> Table {
        let d = self.svm.get_account(&s(table)).expect("table").data;
        assert_eq!(&d[..8], Table::DISCRIMINATOR);
        *bytemuck::from_bytes::<Table>(&d[8..Table::SPACE])
    }

    fn patch_table(&mut self, table: APk, f: impl FnOnce(&mut Table)) {
        let mut acct = self.svm.get_account(&s(table)).expect("table");
        f(bytemuck::from_bytes_mut::<Table>(
            &mut acct.data[8..Table::SPACE],
        ));
        self.svm.set_account(s(table), acct).expect("patch table");
    }

    fn vault(&self, table: APk) -> Vault {
        self.load(vault_addr(table))
    }

    fn config(&self) -> railcar::state::RailcarConfig {
        self.load(config_addr())
    }

    fn core_car(&self, car: &Car) -> ManySeatMatch {
        let d = self.svm.get_account(&s(car.tesoro)).expect("car").data;
        *bytemuck::from_bytes::<ManySeatMatch>(&d[8..ManySeatMatch::SPACE])
    }

    fn page(&self, car: &Car, page: u8) -> SeatPage {
        let d = self
            .svm
            .get_account(&s(page_pda(car.tesoro, page)))
            .expect("page")
            .data;
        *bytemuck::from_bytes::<SeatPage>(&d[8..SeatPage::SPACE])
    }

    fn page_metas(&self, car: &Car) -> Vec<AccountMeta> {
        (0..self.core_car(car).inner.pages)
            .map(|i| rem(page_pda(car.tesoro, i)))
            .collect()
    }

    fn page_with_room(&self, car: &Car) -> u8 {
        let st = self.core_car(car);
        (0..st.inner.pages)
            .find(|&i| {
                let slots = st.inner.page_slots(i);
                self.page(car, i).seats[..slots]
                    .iter()
                    .any(|seat| seat.state() == SeatState::Empty)
            })
            .unwrap_or(st.inner.pages)
    }

    // --- boarding (base) ------------------------------------------------------------------

    fn car_at(&self, no: u64) -> Car {
        let key = railcar::car_address(no);
        let c: railcar::state::Car = self.load(key);
        Car {
            no,
            key,
            tesoro: c.tesoro_match,
            table: railcar::table_address(c.table),
        }
    }

    fn check_ix(&self, car: &Car) -> Instruction {
        ix(
            railcar::ID,
            railcar::accounts::CheckDeparture {
                car: car.key,
                match_state: car.tesoro,
                core_config: tpda(&[V2, CONFIG_SEED]),
                game_record: game_record(),
                game_program: railcar::ID,
                program_data: program_data(),
                authority: authority(),
                tesoro_program: tesoro_core::ID,
            },
            railcar::instruction::CheckDeparture {},
            vec![],
        )
    }

    fn join_ix(&self, p: &Person, car: &Car) -> Instruction {
        let page = self.page_with_room(car);
        self.join_page_ix(p, car, page)
    }

    fn join_page_ix(&self, p: &Person, car: &Car, page: u8) -> Instruction {
        ix(
            tesoro_core::ID,
            tesoro_core::accounts::JoinManySeatMatch {
                payer: p.key,
                player_authority: p.key,
                seat_signer: self
                    .seat_keys
                    .get(&p.account)
                    .map_or(p.key, |k| a(k.pubkey())),
                game_record: game_record(),
                game_program: railcar::ID,
                program_data: program_data(),
                player_account: p.account,
                protections: protections_pda(&p.account),
                match_state: car.tesoro,
                seat_page: page_pda(car.tesoro, page),
                seat_mark: mark_pda(car.tesoro, p.account),
                system_program: anchor_lang::system_program::ID,
                event_authority: tpda(&[b"__event_authority"]),
                program: tesoro_core::ID,
            },
            tesoro_core::instruction::JoinManySeatMatch {
                page,
                entry: RAILCAR_ENTRY,
            },
            vec![],
        )
    }

    /// Boards `car` the way the app does: core's join and Railcar's `check_departure` in one
    /// transaction.
    fn board(&mut self, p: &Person, car: &Car) -> Result<(), Failed> {
        let ixs = [self.join_ix(p, car), self.check_ix(car)];
        let kp = p.kp.insecure_clone();
        let seat_key = self.seat_keys.get(&p.account).map(|k| k.insecure_clone());
        self.send(&ixs, &kp, &seat_key.iter().collect::<Vec<_>>())
    }

    /// Any page's `check_departure` while boarding.
    fn check(&mut self, car: &Car) -> Result<(), Failed> {
        let i = self.check_ix(car);
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])
    }

    fn open_car_ix(&self, p: &Person) -> Instruction {
        let n = flow::load::<TesoroAccount>(&self.svm, p.account).next_match;
        let config = self.config();
        ix(
            railcar::ID,
            railcar::accounts::OpenCar {
                payer: p.key,
                opener: p.key,
                config: config_addr(),
                car: railcar::car_address(config.next_car),
                boarding_match: config.boarding_match,
                match_state: tpda(&[V2, MATCH_SEED, p.account.as_ref(), &n.to_le_bytes()]),
                core_config: tpda(&[V2, CONFIG_SEED]),
                game_record: game_record(),
                game_program: railcar::ID,
                program_data: program_data(),
                opener_account: p.account,
                authority: authority(),
                tesoro_program: tesoro_core::ID,
                system_program: anchor_lang::system_program::ID,
            },
            railcar::instruction::OpenCar { n },
            vec![],
        )
    }

    /// Opens the next car and boards it, in one transaction (as the app does when no car boards).
    fn open_car(&mut self, p: &Person) -> Result<Car, Failed> {
        let no = self.config().next_car;
        let open = self.open_car_ix(p);
        let key = railcar::car_address(no);
        let tesoro = APk::new_from_array(open.accounts[5].pubkey.to_bytes());
        let car = Car {
            no,
            key,
            tesoro,
            table: railcar::table_address((no % u64::from(self.config().tables)) as u16),
        };
        let ixs = [open, self.join_page_ix(p, &car, 0), self.check_ix(&car)];
        let kp = p.kp.insecure_clone();
        let seat_key = self.seat_keys.get(&p.account).map(|k| k.insecure_clone());
        self.send(&ixs, &kp, &seat_key.iter().collect::<Vec<_>>())?;
        Ok(car)
    }

    /// The app's choice: board the car that is boarding, or open the next one.
    fn queue(&mut self, p: &Person) -> Result<Car, Failed> {
        let config = self.config();
        // The last car's account is gone once `finalize` closed it: nothing boards, open the next.
        let last_car_exists = self
            .svm
            .get_account(&s(railcar::car_address(config.next_car.wrapping_sub(1))))
            .is_some();
        if config.next_car > 0 && last_car_exists {
            let car = self.car_at(config.next_car - 1);
            let open = self
                .svm
                .get_account(&s(car.tesoro))
                .is_some_and(|acc| acc.data.len() == ManySeatMatch::SPACE);
            if open && self.core_car(&car).inner.stage() == ManyStage::Boarding {
                self.board(p, &car)?;
                return Ok(car);
            }
        }
        self.open_car(p)
    }

    fn step_off(&mut self, p: &Person, car: &Car) -> Result<(), Failed> {
        let mark: SeatMark = self.load(mark_pda(car.tesoro, p.account));
        let i = ix(
            tesoro_core::ID,
            tesoro_core::accounts::StepOffManySeatMatch {
                caller: p.key,
                match_state: car.tesoro,
                seat_page: page_pda(car.tesoro, mark.seat / SEATS_PER_PAGE as u8),
                player_account: p.account,
                protections: protections_pda(&p.account),
                seat_mark: mark_pda(car.tesoro, p.account),
                mark_payer: mark.payer,
                event_authority: tpda(&[b"__event_authority"]),
                program: tesoro_core::ID,
            },
            tesoro_core::instruction::StepOffManySeatMatch { seat: mark.seat },
            vec![],
        );
        let kp = p.kp.insecure_clone();
        self.send(&[i], &kp, &[])
    }

    fn stage(&self, car: &Car) -> ManyStage {
        self.core_car(car).inner.stage()
    }

    // --- the ride (rollup) ----------------------------------------------------------------

    fn start_ix(&self, car: &Car, previous: APk) -> Instruction {
        ix(
            railcar::ID,
            railcar::accounts::StartRide {
                payer: a(self.oracle.pubkey()),
                table: car.table,
                vault: vault_addr(car.table),
                car: car.key,
                match_state: car.tesoro,
                previous_receipt: receipt(previous),
                oracle_queue: sdk_key(ephemeral_rollups_sdk::vrf::consts::DEFAULT_EPHEMERAL_QUEUE),
                program_identity: rpda(&[ephemeral_rollups_sdk::vrf::consts::IDENTITY]),
                vrf_program: sdk_key(ephemeral_rollups_sdk::vrf::consts::VRF_PROGRAM_ID),
                slot_hashes: a(solana_sdk::sysvar::slot_hashes::ID),
                system_program: anchor_lang::system_program::ID,
            },
            railcar::instruction::StartRide {},
            self.page_metas(car),
        )
    }

    fn start_ride(&mut self, car: &Car) -> Result<(), Failed> {
        let previous = APk::new_from_array(self.table(car.table).tesoro_match);
        let i = self.start_ix(car, previous);
        let payer = self.oracle.insecure_clone();
        self.send(&[cu_limit(1_400_000), i], &payer, &[])
    }

    /// The VRF program's callback: its scoped identity signs, as the oracle's CPI makes it.
    fn callback(&mut self, table: APk, randomness: [u8; 32]) -> Result<(), Failed> {
        let nonce = self.table(table).req_nonce();
        self.callback_for(table, nonce, randomness)
    }

    /// The callback of request number `nonce` (an old request's answer names its own marker).
    fn callback_for(&mut self, table: APk, nonce: u64, randomness: [u8; 32]) -> Result<(), Failed> {
        let identity = sdk_key(ephemeral_rollups_sdk::vrf::consts::scoped_vrf_identity(
            &railcar::ID,
        ));
        let i = ix(
            railcar::ID,
            railcar::accounts::DrawCallback {
                vrf_program_identity: identity,
                table,
                vault: vault_addr(table),
                request: Table::request_marker(&table, nonce),
            },
            railcar::instruction::DrawCallback { randomness },
            vec![],
        );
        let payer = self.oracle.insecure_clone();
        self.svm.expire_blockhash();
        let msg = solana_sdk::message::Message::new_with_blockhash(
            &[i],
            Some(&payer.pubkey()),
            &self.svm.latest_blockhash(),
        );
        let mut tx = Transaction::new_unsigned(msg);
        tx.partial_sign(&[&payer], self.svm.latest_blockhash());
        let r = self.svm.send_transaction(tx);
        self.finish(r)
    }

    fn magic_accounts(&self) -> (APk, APk, APk) {
        (
            table_kit::fee_vault_address(&railcar::TEE_VALIDATOR),
            sdk_key(ephemeral_rollups_sdk::consts::MAGIC_CONTEXT_ID),
            sdk_key(ephemeral_rollups_sdk::consts::MAGIC_PROGRAM_ID),
        )
    }

    /// A page's signal. A signal that ends the ride commits it (stood in: base now holds it).
    fn signal(&mut self, table: APk) -> Result<(), Failed> {
        let (fee, context, magic) = self.magic_accounts();
        let i = ix(
            railcar::ID,
            railcar::accounts::Signal {
                caller: a(self.oracle.pubkey()),
                table,
                vault: vault_addr(table),
                sponsor: sponsor_addr(),
                magic_fee_vault: fee,
                magic_context: context,
                magic_program: magic,
            },
            railcar::instruction::Signal {},
            vec![],
        );
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])?;
        self.commit_if_ended(table);
        Ok(())
    }

    fn commit_if_ended(&mut self, table: APk) {
        let t = self.table(table);
        if t.phase == PHASE_OVER && t.dirty == 0 {
            self.commit_standin(table);
        }
    }

    /// Table seat of `p` on the ride.
    fn seat_of(&self, table: APk, p: &Person) -> u8 {
        let t = self.table(table);
        (0..t.seated)
            .find(|&i| t.seats[usize::from(i)].account == p.account.to_bytes())
            .expect("on the ride")
    }

    fn jump_ix(&self, table: APk, p: &Person, car_no: u64, seat: u8) -> Instruction {
        let (fee, context, magic) = self.magic_accounts();
        ix(
            railcar::ID,
            railcar::accounts::Jump {
                player: p.key,
                table,
                vault: vault_addr(table),
                sponsor: sponsor_addr(),
                magic_fee_vault: fee,
                magic_context: context,
                magic_program: magic,
            },
            railcar::instruction::Jump { car_no, seat },
            vec![],
        )
    }

    fn jump(&mut self, table: APk, p: &Person) -> Result<(), Failed> {
        let seat = self.seat_of(table, p);
        let car_no = self.table(table).car_no();
        let i = self.jump_ix(table, p, car_no, seat);
        let kp = p.kp.insecure_clone();
        self.send(&[i], &kp, &[])?;
        self.commit_if_ended(table);
        Ok(())
    }

    /// Slot `secs` seconds into the ride.
    fn ride_at(&self, table: APk, secs: f64) -> u64 {
        self.table(table).ride_slot() + (secs * SPS as f64).round() as u64
    }

    /// The first slot at or after ride ms `ms`.
    fn at_ms(&mut self, table: APk, ms: u32) {
        let slot = self.table(table).ride_slot() + u64::from(ms).div_ceil(1_000 / SPS);
        self.set_slot(slot);
    }

    /// The Impact slot of the ride on `table` (with the Brakes so far).
    fn impact_slot(&self, table: APk) -> u64 {
        let impact = railcar::ride::impact_ms(&self.vault(table));
        self.table(table).ride_slot() + u64::from(impact).div_ceil(1_000 / SPS)
    }

    // --- Brakes (rollup) --------------------------------------------------------------------

    /// Stands in for the first `bind_brake` of a seat index, whose ephemeral-account CPI needs
    /// MagicBlock: the Brake seat exists, never bound.
    fn brake_seat_standin(&mut self, table: APk, seat: u8) {
        let (key, bump) = railcar::brake_seat_address(&table, seat);
        let blank = BrakeSeat {
            version: BrakeSeat::VERSION,
            bump,
            table,
            seat,
            bound: 0,
            car_no: 0,
            used: 0,
            press_ms: 0,
            reserved: [0; 16],
        };
        self.put(key, &blank, railcar::ID);
    }

    fn brake_seat(&self, table: APk, seat: u8) -> BrakeSeat {
        self.load(railcar::brake_seat_address(&table, seat).0)
    }

    fn bind_ix(&self, table: APk, p: &Person, car_no: u64, seat: u8) -> Instruction {
        let brake_seat = railcar::brake_seat_address(&table, seat).0;
        ix(
            railcar::ID,
            railcar::accounts::BindBrake {
                caller: a(self.oracle.pubkey()),
                table,
                player_account: p.account,
                brake_seat,
                brake_permission: APk::find_program_address(
                    &[
                        ephemeral_rollups_sdk::access_control::structs::PERMISSION_SEED,
                        brake_seat.as_ref(),
                    ],
                    &sdk_key(ephemeral_rollups_sdk::consts::PERMISSION_PROGRAM_ID),
                )
                .0,
                permission_program: sdk_key(ephemeral_rollups_sdk::consts::PERMISSION_PROGRAM_ID),
                ephemeral_vault: sdk_key(ephemeral_rollups_sdk::consts::EPHEMERAL_VAULT_ID),
                magic_program: sdk_key(ephemeral_rollups_sdk::consts::MAGIC_PROGRAM_ID),
            },
            railcar::instruction::BindBrake { car_no, seat },
            vec![],
        )
    }

    /// Binds `p`'s Brake seat (the stand-in first, when the seat index is new).
    fn bind(&mut self, table: APk, p: &Person) -> Result<(), Failed> {
        let seat = self.seat_of(table, p);
        let (key, _) = railcar::brake_seat_address(&table, seat);
        if self
            .svm
            .get_account(&s(key))
            .is_none_or(|acc| acc.data.is_empty())
        {
            self.brake_seat_standin(table, seat);
        }
        let car_no = self.table(table).car_no();
        let i = self.bind_ix(table, p, car_no, seat);
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])
    }

    fn bind_all(&mut self, table: APk, riders: &[Person]) {
        for p in riders {
            self.bind(table, p).expect("bind");
        }
    }

    fn tick_ix(&self, table: APk, p: &Person, car_no: u64, seat: u8, brake: bool) -> Instruction {
        let (fee, context, magic) = self.magic_accounts();
        ix(
            railcar::ID,
            railcar::accounts::Tick {
                player: p.key,
                table,
                vault: vault_addr(table),
                brake_seat: railcar::brake_seat_address(&table, seat).0,
                sponsor: sponsor_addr(),
                magic_fee_vault: fee,
                magic_context: context,
                magic_program: magic,
            },
            railcar::instruction::Tick {
                car_no,
                seat,
                brake: u8::from(brake),
            },
            vec![],
        )
    }

    /// `p`'s page ticks, pressing the Brake when `brake`.
    fn tick(&mut self, table: APk, p: &Person, brake: bool) -> Result<(), Failed> {
        let seat = self.seat_of(table, p);
        let car_no = self.table(table).car_no();
        let i = self.tick_ix(table, p, car_no, seat, brake);
        let kp = p.kp.insecure_clone();
        self.send(&[i], &kp, &[])?;
        self.commit_if_ended(table);
        Ok(())
    }

    fn brake(&mut self, table: APk, p: &Person) -> Result<(), Failed> {
        self.tick(table, p, true)
    }

    /// Compute units `ixs` would take now, signed by `payer` (nothing changes).
    fn simulate_cu(&mut self, ixs: &[Instruction], payer: &Keypair) -> u64 {
        self.svm.expire_blockhash();
        let tx = Transaction::new_signed_with_payer(
            ixs,
            Some(&payer.pubkey()),
            &[payer],
            self.svm.latest_blockhash(),
        );
        match self.svm.simulate_transaction(tx) {
            Ok(info) => info.meta.compute_units_consumed,
            Err(e) => panic!("simulation failed: {:?}\n{:#?}", e.err, e.meta.logs),
        }
    }

    fn at_ride(&mut self, table: APk, secs: f64) {
        let slot = self.ride_at(table, secs);
        self.set_slot(slot);
    }

    // --- settlement (base) ----------------------------------------------------------------

    /// Runs `f` with base's view of the Table: the committed bytes, owned by the delegation
    /// program. The rollup Table is put back afterwards.
    fn on_base<R>(&mut self, table: APk, f: impl FnOnce(&mut Self) -> R) -> R {
        let live = self.svm.get_account(&s(table));
        if let Some(bytes) = self.committed.get(&table).cloned() {
            self.svm
                .set_account(
                    s(table),
                    Account {
                        lamports: SOL,
                        data: bytes,
                        owner: s(dlp()),
                        executable: false,
                        rent_epoch: 0,
                    },
                )
                .expect("base view");
        }
        let r = f(self);
        if let Some(acct) = live {
            self.svm.set_account(s(table), acct).expect("restore live");
        }
        r
    }

    fn finalize_ix(&self, car: &Car, pages: Vec<AccountMeta>) -> Instruction {
        let c: railcar::state::Car = self.load(car.key);
        ix(
            railcar::ID,
            railcar::accounts::Finalize {
                caller: a(self.admin.pubkey()),
                car: car.key,
                car_payer: c.payer,
                table: car.table,
                match_state: car.tesoro,
                core_config: tpda(&[V2, CONFIG_SEED]),
                game_record: game_record(),
                authority: authority(),
                game_program: railcar::ID,
                program_data: program_data(),
                receipt: receipt(car.tesoro),
                system_program: anchor_lang::system_program::ID,
                core_event_authority: tpda(&[b"__event_authority"]),
                tesoro_program: tesoro_core::ID,
            },
            railcar::instruction::Finalize {},
            pages,
        )
    }

    /// What `finalize` takes after its fixed accounts for base's copy of the Table: the car's
    /// pages and, when that copy is a finished placed ride, the departure Tournament and each
    /// placed Player's TXP record and shard (core finds them by address).
    fn finalize_remaining(&self, car: &Car) -> Vec<AccountMeta> {
        let mut metas = self.page_metas(car);
        let Some(bytes) = self.committed.get(&car.table) else {
            return metas;
        };
        let t = *bytemuck::from_bytes::<Table>(&bytes[8..Table::SPACE]);
        if t.phase != PHASE_OVER || t.outcome != OUTCOME_PLACED {
            return metas;
        }
        let tournament = self.core_car(car).inner.tournament();
        metas.push(AccountMeta::new_readonly(
            s(tournament_pda(tournament)),
            false,
        ));
        for place in t.places.iter().filter(|p| **p != NO_SEAT) {
            let player = APk::new_from_array(t.seats[usize::from(*place)].account);
            let shard = tesoro_core::ledger::shard_of(&player.to_bytes());
            for key in [
                txp_record_pda(tournament, &player).0,
                shard_pda(tournament, shard).0,
            ] {
                if !metas.iter().any(|m| m.pubkey == s(key)) {
                    metas.push(rem(key));
                }
            }
        }
        metas
    }

    fn finalize_with(&mut self, car: &Car, pages: Vec<AccountMeta>) -> Result<(), Failed> {
        let i = self.finalize_ix(car, pages);
        let payer = self.admin.insecure_clone();
        let table = car.table;
        self.on_base(table, |env| env.send_v0(&[cu_limit(1_400_000), i], &payer))
    }

    /// `finalize` as the finish flow sends it: `reveal_ride` first (unless done), then `finalize`.
    fn finalize(&mut self, car: &Car) -> Result<(), Failed> {
        let c: railcar::state::Car = self.load(car.key);
        if !c.revealed {
            self.reveal(car)?;
        }
        let remaining = self.finalize_remaining(car);
        self.finalize_with(car, remaining)
    }

    fn reveal_ix(&self, car: &Car, pages: Vec<AccountMeta>) -> Instruction {
        ix(
            railcar::ID,
            railcar::accounts::RevealRide {
                caller: a(self.admin.pubkey()),
                car: car.key,
                table: car.table,
                match_state: car.tesoro,
                core_event_authority: tpda(&[b"__event_authority"]),
                tesoro_program: tesoro_core::ID,
                event_authority: rpda(&[b"__event_authority"]),
                program: railcar::ID,
            },
            railcar::instruction::RevealRide {},
            pages,
        )
    }

    fn reveal(&mut self, car: &Car) -> Result<(), Failed> {
        let pages = self.page_metas(car);
        let i = self.reveal_ix(car, pages);
        let payer = self.admin.insecure_clone();
        let table = car.table;
        self.on_base(table, |env| env.send_v0(&[cu_limit(1_400_000), i], &payer))
    }

    /// The `RideRevealed` the last transaction emitted, and its event-CPI data length.
    fn revealed(&self) -> (railcar::RideRevealed, usize) {
        let d = self
            .last_events
            .iter()
            .find(|d| d.len() >= 16 && d[8..16] == *railcar::RideRevealed::DISCRIMINATOR)
            .expect("RideRevealed");
        (
            railcar::RideRevealed::deserialize(&mut &d[16..]).expect("decode"),
            d.len(),
        )
    }

    /// One seat page's refund, as core's `refund_many_seat_page` takes it.
    fn refund_page_ix(&self, car: &Car, page: u8, caller: APk) -> Instruction {
        let mut remaining = Vec::new();
        for seat in self
            .page(car, page)
            .seats
            .iter()
            .filter(|x| x.state() == SeatState::Seated)
        {
            let player = APk::new_from_array(seat.player());
            remaining.push(rem(player));
            if seat.limit_from() != 0 {
                remaining.push(rem(protections_pda(&player)));
            }
        }
        ix(
            tesoro_core::ID,
            tesoro_core::accounts::RefundManySeatPage {
                caller,
                match_state: car.tesoro,
                seat_page: page_pda(car.tesoro, page),
                event_authority: tpda(&[b"__event_authority"]),
                program: tesoro_core::ID,
            },
            tesoro_core::instruction::RefundManySeatPage { page },
            remaining,
        )
    }

    /// Pays every page of a refunding car, one transaction each.
    fn pay_pages(&mut self, car: &Car) {
        let payer = self.admin.insecure_clone();
        for page in 0..self.core_car(car).inner.pages {
            let i = self.refund_page_ix(car, page, a(payer.pubkey()));
            self.send(&[i], &payer, &[]).expect("refund page");
        }
    }

    /// `finalize`, and for a refund every page paid: the car is finished.
    fn settle(&mut self, car: &Car) {
        self.finalize(car).expect("finalize");
        if self.stage(car) == ManyStage::Refunding {
            self.pay_pages(car);
        }
        assert_eq!(self.stage(car), ManyStage::Closed);
    }
}

/// A VRF output whose ride satisfies `want`.
fn draw_where(want: impl Fn(&railcar::engine::Ride) -> bool) -> [u8; 32] {
    for i in 0u64..100_000 {
        let mut d = [0u8; 32];
        for (k, w) in d.chunks_exact_mut(8).enumerate() {
            let mut z = (i * 4 + k as u64)
                .wrapping_add(1)
                .wrapping_mul(0x9E37_79B9_7F4A_7C15);
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z ^= z >> 31;
            w.copy_from_slice(&z.to_le_bytes());
        }
        if want(&railcar::engine::ride(&d)) {
            return d;
        }
    }
    panic!("no draw found");
}

/// `n` riders boarded a car through the Queue (the 5th fixed the end time).
fn boarded(env: &mut Env, n: usize) -> (Car, Vec<Person>) {
    let riders: Vec<Person> = (0..n).map(|_| env.rider()).collect();
    let mut car = None;
    for p in &riders {
        car = Some(env.queue(p).expect("board"));
    }
    (car.expect("a car"), riders)
}

/// Five riders' car, departed at the end of its countdown, the ride running with `draw`.
fn riding(draw: [u8; 32]) -> (Env, Car, Vec<Person>) {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 5);
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("check");
    assert_eq!(env.stage(&car), ManyStage::Departed);
    env.start_ride(&car).expect("start ride");
    env.callback(car.table, draw).expect("callback");
    (env, car, riders)
}

const ANA: usize = 0;
const BEN: usize = 1;
const CY: usize = 2;
const DEE: usize = 3;
const EVE: usize = 4;

// =========================================================================================
// The worked example
// =========================================================================================

#[test]
fn the_worked_example_gives_txp_to_the_point() {
    let draw = draw_where(|r| r.crash_ms >= 30_000);
    let (mut env, car, riders) = riding(draw);
    for (who, secs) in [(ANA, 8.0), (CY, 27.0), (BEN, 28.0), (DEE, 29.0)] {
        env.at_ride(car.table, secs);
        env.jump(car.table, &riders[who]).expect("jump");
    }
    let t = env.table(car.table);
    assert_eq!((t.jumps, t.aboard, t.phase), (4, 1, PHASE_RIDING));
    // Eve is aboard: the first signal from the Impact slot ends the ride and commits it
    env.at_ride(car.table, 29.5);
    env.signal(car.table).expect("signal");
    assert_eq!(env.table(car.table).phase, PHASE_RIDING);
    let impact = env.impact_slot(car.table);
    env.set_slot(impact - 1);
    env.signal(car.table).expect("signal");
    assert_eq!(
        env.table(car.table).phase,
        PHASE_RIDING,
        "a slot before the wall"
    );
    env.set_slot(impact);
    env.signal(car.table).expect("impact");
    let t = env.table(car.table);
    assert_eq!(
        (t.phase, t.outcome, t.dirty),
        (PHASE_OVER, OUTCOME_PLACED, 0)
    );
    env.finalize(&car).expect("finalize");
    env.write_events_fixture("worked-example", &riders);
    // 5 Gemas aboard: 250 TXP. Dee last off 151, Ben 62, Cy 37, Ana (early) and Eve (aboard) 0
    assert_eq!(txps(&env, &riders), vec![0, 62, 37, 151, 0]);
    assert_burned(&env, &riders);
    assert_eq!(env.stage(&car), ManyStage::Closed);
    assert!(
        env.svm
            .get_account(&s(car.key))
            .is_none_or(|acc| acc.lamports == 0),
        "the car closed with its settlement"
    );
}

// =========================================================================================
// Who gets what
// =========================================================================================

/// The car settled, then each rider's TXP in Tournament 1.
fn settle_txp(env: &mut Env, car: &Car, riders: &[Person]) -> Vec<u64> {
    env.settle(car);
    txps(env, riders)
}

fn txps(env: &Env, riders: &[Person]) -> Vec<u64> {
    riders.iter().map(|p| env.txp(p)).collect()
}

/// A placed ride burns every entry aboard: each rider is 1 Gema down.
fn assert_burned(env: &Env, riders: &[Person]) {
    for p in riders {
        assert_eq!(env.gemas(p), START_GEMAS - flow::ONE_GEMA);
    }
}

/// A refund gives every entry back: each rider has what they started with and no TXP.
fn assert_refunded(env: &Env, riders: &[Person]) {
    for p in riders {
        assert_eq!(env.gemas(p), START_GEMAS);
        assert_eq!(env.txp(p), 0);
        assert!(
            env.svm
                .get_account(&s(txp_record_pda(1, &p.account).0))
                .is_none_or(|acc| acc.lamports == 0),
            "no TXP record"
        );
    }
}

fn end_by_signal(env: &mut Env, car: &Car) {
    let impact = env.impact_slot(car.table);
    env.set_slot(impact);
    env.signal(car.table).expect("impact");
    assert_eq!(env.table(car.table).phase, PHASE_OVER);
}

#[test]
fn nobody_jumping_refunds_every_entry_with_no_txp() {
    let (mut env, car, riders) = riding(draw_where(|r| r.crash_ms < 40_000));
    end_by_signal(&mut env, &car);
    assert_eq!(env.table(car.table).outcome, OUTCOME_REFUND);
    env.settle(&car);
    assert_refunded(&env, &riders);
}

#[test]
fn one_jumper_takes_all_the_txp_and_two_split_seventy_thirty() {
    let draw = draw_where(|r| r.crash_ms >= 40_000);
    // one: Dee off at 12 s takes the whole 250 TXP
    let (mut env, car, riders) = riding(draw);
    env.at_ride(car.table, 12.0);
    env.jump(car.table, &riders[DEE]).expect("jump");
    end_by_signal(&mut env, &car);
    assert_eq!(settle_txp(&mut env, &car, &riders), vec![0, 0, 0, 250, 0]);
    assert_burned(&env, &riders);
    // two: Cy at 30 s, Ben at 31 s; Ben, last off, gets 70% of 250 and Cy 30%
    let (mut env, car, riders) = riding(draw);
    env.at_ride(car.table, 30.0);
    env.jump(car.table, &riders[CY]).expect("jump");
    env.at_ride(car.table, 31.0);
    env.jump(car.table, &riders[BEN]).expect("jump");
    end_by_signal(&mut env, &car);
    assert_eq!(settle_txp(&mut env, &car, &riders), vec![0, 175, 75, 0, 0]);
    assert_burned(&env, &riders);
}

#[test]
fn when_everyone_jumps_the_ride_ends_at_the_last_jump() {
    let (mut env, car, riders) = riding(draw_where(|r| r.crash_ms >= 30_000));
    for (i, p) in riders.iter().enumerate() {
        env.at_ride(car.table, 5.0 + i as f64);
        env.jump(car.table, p).expect("jump");
    }
    let t = env.table(car.table);
    assert_eq!((t.phase, t.aboard, t.over_ms()), (PHASE_OVER, 0, 9_000));
    // Ana and Ben, off first, get nothing; Eve, last off, gets 151, Dee 62, Cy 37
    assert_eq!(settle_txp(&mut env, &car, &riders), vec![0, 0, 37, 62, 151]);
    assert_burned(&env, &riders);
}

#[test]
fn a_jump_at_or_after_the_impact_slot_ends_the_ride_with_the_player_aboard() {
    let (mut env, car, riders) = riding(draw_where(|r| r.crash_ms >= 20_000));
    env.at_ride(car.table, 11.0);
    env.jump(car.table, &riders[ANA]).expect("jump");
    // the last slot before the wall still counts
    let impact = env.impact_slot(car.table);
    env.set_slot(impact - 1);
    env.jump(car.table, &riders[BEN]).expect("in time");
    // Cy's Jump lands on the Impact slot: it succeeds, ends the ride, and Cy is aboard
    env.set_slot(impact);
    env.jump(car.table, &riders[CY]).expect("the ride ends");
    let t = env.table(car.table);
    assert_eq!((t.phase, t.jumps), (PHASE_OVER, 2));
    let cy = env.seat_of(car.table, &riders[CY]);
    assert!(t.seats[usize::from(cy)].aboard());
    // after the end nothing more is taken
    let late = env.jump(car.table, &riders[DEE]).unwrap_err();
    assert_eq!(code(&late), rcode(railcar::RailcarError::WrongPhase));
}

#[test]
fn jumps_are_ordered_as_they_arrive_even_in_the_same_slot() {
    let (mut env, car, riders) = riding(draw_where(|r| r.crash_ms >= 30_000));
    env.at_ride(car.table, 20.0);
    env.jump(car.table, &riders[BEN]).expect("Ben first");
    env.jump(car.table, &riders[ANA])
        .expect("Ana second, same slot");
    let t = env.table(car.table);
    let order = |p: &Person| t.seats[usize::from(env.seat_of(car.table, p))].order;
    assert_eq!((order(&riders[BEN]), order(&riders[ANA])), (1, 2));
    end_by_signal(&mut env, &car);
    // Ana was last off: 70% of 250 TXP, Ben 30%
    assert_eq!(settle_txp(&mut env, &car, &riders), vec![175, 75, 0, 0, 0]);
    assert_burned(&env, &riders);
}

#[test]
fn a_jump_names_its_car_and_its_own_seat() {
    let (mut env, car, riders) = riding(draw_where(|r| r.crash_ms >= 30_000));
    env.at_ride(car.table, 15.0);
    let seat = env.seat_of(car.table, &riders[ANA]);
    let stale = env.jump_ix(car.table, &riders[ANA], car.no + 2, seat);
    let kp = riders[ANA].kp.insecure_clone();
    let err = env.send(&[stale], &kp, &[]).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::StaleBinding));
    let bens = env.seat_of(car.table, &riders[BEN]);
    let wrong = env.jump_ix(car.table, &riders[ANA], car.no, bens);
    let err = env.send(&[wrong], &kp, &[]).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::NotAPlayer));
    assert_eq!(env.table(car.table).jumps, 0);
}

/// A draw whose ride is long enough for every lead and shows the bolt and the sparks or not, as asked.
fn draw_showing(bolt: bool, sparks: bool) -> [u8; 32] {
    draw_where(|r| {
        r.crash_ms >= 60_000
            && r.screw_at_ms > 25_000
            && r.bolt_at_ms.is_some() == bolt
            && r.spark_at_ms.is_some() == sparks
    })
}

#[test]
fn signals_show_the_tells_only_once_the_car_passes_them() {
    let (mut env, car, _riders) = riding(draw_showing(true, true));
    let v = env.vault(car.table);
    let falses = v.false_len;
    let slot_before =
        env.table(car.table).ride_slot() + u64::from(v.screw_at_ms - 1) / (1_000 / SPS);
    env.set_slot(slot_before);
    env.signal(car.table).expect("signal");
    let t = env.table(car.table);
    assert_eq!((t.screws, t.tell), (falses, 0));
    env.at_ms(car.table, v.screw_at_ms);
    env.signal(car.table).expect("signal");
    let t = env.table(car.table);
    assert_eq!((t.screws, t.tell), (falses + 1, 0));
    env.at_ms(car.table, v.bolt_at_ms);
    env.signal(car.table).expect("signal");
    assert_eq!(env.table(car.table).tell, TELL_BOLT);
    env.at_ms(car.table, v.spark_at_ms);
    env.signal(car.table).expect("signal");
    let t = env.table(car.table);
    assert_eq!((t.tell, t.phase), (TELL_BOLT | TELL_SPARKS, PHASE_RIDING));
}

/// Decisions Q39: a ride may show the bolt, the sparks, both or neither. Up to the last slot before the
/// Impact the public Table shows the screws and exactly the Tells the ride shows; the wall still comes.
#[test]
fn a_tell_the_ride_does_not_show_never_reaches_the_public_table() {
    for (bolt, sparks) in [(true, true), (true, false), (false, true), (false, false)] {
        let (mut env, car, riders) = riding(draw_showing(bolt, sparks));
        let v = env.vault(car.table);
        assert_eq!(v.bolt_at_ms == railcar::engine::NEVER_MS, !bolt);
        assert_eq!(v.spark_at_ms == railcar::engine::NEVER_MS, !sparks);
        let last = env.impact_slot(car.table) - 1;
        env.set_slot(last);
        env.signal(car.table).expect("signal");
        let t = env.table(car.table);
        let want = if bolt { TELL_BOLT } else { 0 } | if sparks { TELL_SPARKS } else { 0 };
        assert_eq!(
            (t.screws, t.tell, t.phase),
            (v.false_len + 1, want, PHASE_RIDING),
            "bolt {bolt}, sparks {sparks}"
        );
        // Ana is still in time; the next slot is the wall.
        env.jump(car.table, &riders[ANA]).expect("jump");
        env.set_slot(last + 1);
        env.signal(car.table).expect("signal");
        assert_eq!(
            env.table(car.table).phase,
            PHASE_OVER,
            "bolt {bolt}, sparks {sparks}"
        );
    }
}

#[test]
fn a_draw_that_never_comes_refunds_the_car() {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 5);
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    env.start_ride(&car).expect("start");
    assert_eq!(env.table(car.table).phase, PHASE_DRAWING);
    let started = env.table(car.table).started_slot();
    env.set_slot(started + railcar::state::DRAW_WINDOW_SLOTS);
    env.signal(car.table).expect("still waiting");
    assert_eq!(env.table(car.table).phase, PHASE_DRAWING);
    env.set_slot(started + railcar::state::DRAW_WINDOW_SLOTS + 1);
    let late = env.callback(car.table, [1; 32]).unwrap_err();
    assert_eq!(code(&late), rcode(railcar::RailcarError::StaleRequest));
    env.signal(car.table).expect("void");
    let t = env.table(car.table);
    assert_eq!(
        (t.outcome, t.reason),
        (OUTCOME_REFUND, railcar::state::REASON_NO_DRAW)
    );
    env.settle(&car);
    assert_refunded(&env, &riders);
}

#[test]
fn a_draw_after_cores_deadline_starts_no_ride() {
    // The rollup stops for a day during the draw: hours pass, a handful of slots do.
    let mut env = Env::new(2);
    let (car, _riders) = boarded(&mut env, 5);
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    env.start_ride(&car).expect("start");
    let t = env.table(car.table);
    env.set_clock(t.started_slot() + 10, t.deadline_abs());
    let late = env.callback(car.table, [1; 32]).unwrap_err();
    assert_eq!(code(&late), rcode(railcar::RailcarError::StaleRequest));
    env.signal(car.table).expect("void");
    let t = env.table(car.table);
    assert_eq!(
        (t.phase, t.outcome, t.reason),
        (PHASE_OVER, OUTCOME_REFUND, railcar::state::REASON_NO_DRAW)
    );
}

// =========================================================================================
// Boarding
// =========================================================================================

#[test]
fn the_car_waits_below_five_and_leaves_thirty_seconds_after_the_fifth() {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 4);
    env.set_time(env.now + 10_000);
    env.check(&car).expect("no-op");
    assert_eq!(
        env.stage(&car),
        ManyStage::Boarding,
        "no time limit below 5"
    );
    let fifth = env.rider();
    env.queue(&fifth).expect("fifth");
    let first = env.core_car(&car).inner.first_min_at();
    assert_eq!(first, env.now);
    env.set_time(first + COUNTDOWN_SECS - 1);
    env.check(&car).expect("no-op");
    assert_eq!(env.stage(&car), ManyStage::Boarding);
    env.set_time(first + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    assert_eq!(env.stage(&car), ManyStage::Departed);
    assert_eq!(env.core_car(&car).inner.seated, 5);
    drop(riders);
}

#[test]
fn stepping_off_and_back_on_never_moves_the_departure_time() {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 5);
    let first = env.core_car(&car).inner.first_min_at();
    env.set_time(first + 20);
    env.step_off(&riders[BEN], &car).expect("step off");
    env.set_time(first + 25);
    env.queue(&riders[BEN]).expect("back on");
    assert_eq!(
        env.core_car(&car).inner.min_since(),
        first + 25,
        "core's countdown restarted"
    );
    env.set_time(first + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    assert_eq!(
        env.stage(&car),
        ManyStage::Departed,
        "the first end time holds"
    );
}

#[test]
fn a_car_short_of_five_at_its_end_time_leaves_the_moment_a_fifth_boards() {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 5);
    let first = env.core_car(&car).inner.first_min_at();
    env.set_time(first + 20);
    env.step_off(&riders[EVE], &car).expect("step off");
    env.set_time(first + COUNTDOWN_SECS + 1);
    env.check(&car).expect("no-op");
    assert_eq!(env.stage(&car), ManyStage::Boarding, "never with 4");
    env.set_time(first + 300);
    let newcomer = env.rider();
    let boarded_car = env.queue(&newcomer).expect("board");
    assert_eq!(boarded_car.key, car.key);
    assert_eq!(
        env.stage(&car),
        ManyStage::Departed,
        "left in the 5th's transaction"
    );
}

/// What `finalize` may use at its worst: a 100-seat car, whatever its Jumps, in one transaction
/// with no compute-budget instruction (the default 200,000 units). `finalize` now carries core's
/// whole settle (the burn, three TXP records and shards, the receipt), so the 125,000-unit chunk
/// target of the paid-out design (measured 104,795 CU then) no longer applies.
const FINALIZE_CU_BUDGET: u64 = 200_000;

/// Bytes of the legacy transaction `ixs` would be (signatures included).
fn legacy_size(env: &mut Env, ixs: &[Instruction], payer: &Keypair) -> usize {
    env.svm.expire_blockhash();
    let tx = Transaction::new_signed_with_payer(
        ixs,
        Some(&payer.pubkey()),
        &[payer],
        env.svm.latest_blockhash(),
    );
    tx.message.serialize().len() + 1 + 64 * tx.signatures.len()
}

/// Bytes of the v0 transaction `ixs` would be, with a lookup table holding `table` (signatures
/// included).
fn v0_size(env: &mut Env, ixs: &[Instruction], payer: &Keypair, table: Vec<Pk>) -> usize {
    use solana_sdk::message::{v0, AddressLookupTableAccount, VersionedMessage};
    use solana_sdk::transaction::VersionedTransaction;
    let alt = AddressLookupTableAccount {
        key: Keypair::new().pubkey(),
        addresses: table,
    };
    env.svm.expire_blockhash();
    let msg = v0::Message::try_compile(&payer.pubkey(), ixs, &[alt], env.svm.latest_blockhash())
        .expect("compile v0");
    let tx = VersionedTransaction::try_new(VersionedMessage::V0(msg), &[payer]).expect("sign v0");
    tx.message.serialize().len() + 1 + 64 * tx.signatures.len()
}

/// A full car of 100 riders, the first `jumpers` of them Jumping at 5 s, 6 s, ... (so the last of
/// them is last off), the ride over and revealed, base holding the committed Table.
fn hundred_riders_jumped(jumpers: usize) -> (Env, Car, Vec<Person>) {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 100);
    assert_eq!(
        env.stage(&car),
        ManyStage::Departed,
        "a full car leaves in the transaction that fills it"
    );
    env.start_ride(&car).expect("start");
    println!("start_ride, 100 seats: {} CU", env.last_cu);
    env.callback(car.table, draw_where(|r| r.crash_ms >= 60_000))
        .expect("draw");
    assert_eq!(env.table(car.table).seated, 100);
    for (k, p) in riders.iter().take(jumpers).enumerate() {
        env.at_ride(car.table, 5.0 + k as f64);
        env.jump(car.table, p).expect("jump");
    }
    end_by_signal(&mut env, &car);
    println!("impact signal, 100 seats: {} CU", env.last_cu);
    env.reveal(&car).expect("reveal");
    let (event, bytes) = env.revealed();
    println!(
        "reveal_ride, 100 seats: {} CU, event {bytes} B",
        env.last_cu
    );
    assert_eq!((event.seats.len(), event.brakes.len()), (100, 0));
    (env, car, riders)
}

#[test]
fn a_hundred_players_ride_one_car_and_the_hundred_and_first_boards_the_next() {
    let (mut env, car, riders) = hundred_riders_jumped(13);
    let late = env.rider();
    let next = env.queue(&late).expect("next car");
    assert_eq!((next.no, env.stage(&next)), (1, ManyStage::Boarding));
    assert_eq!(next.table, railcar::table_address(1));
    // 10 Jump early, then the last three; everyone else is aboard at Impact
    let remaining = env.finalize_remaining(&car);
    let finalize = env.finalize_ix(&car, remaining);
    let payer = env.admin.insecure_clone();
    let table = car.table;
    env.on_base(table, |e| {
        e.send_v0(&[cu_limit(1_400_000), finalize], &payer)
    })
    .expect("finalize");
    println!("finalize, 100 seats, 13 Jumps: {} CU", env.last_cu);
    // ticket 19 case A: 13 Jumps (10 early, 3 places), no Brake
    assert!(
        env.last_cu < FINALIZE_CU_BUDGET,
        "finalize, 100 seats, 13 Jumps: {} CU",
        env.last_cu
    );
    // 100 Gemas aboard: 5,000 TXP; the last three off (riders 12, 11, 10) get 3,000 / 1,250 / 750
    let txp = txps(&env, &riders);
    assert_eq!((txp[12], txp[11], txp[10]), (3_000, 1_250, 750));
    assert_eq!(txp.iter().sum::<u64>(), 5_000);
    assert_burned(&env, &riders);
    assert_eq!(
        env.gemas(&late),
        START_GEMAS - flow::ONE_GEMA,
        "boarded car 1"
    );
}

#[test]
fn a_hundred_riders_three_jump_and_finalize_fits_one_transaction() {
    let (mut env, car, riders) = hundred_riders_jumped(3);
    let late = env.rider();
    let next = env.queue(&late).expect("the 101st boards the next car");
    assert_eq!((next.no, env.stage(&next)), (1, ManyStage::Boarding));
    let remaining = env.finalize_remaining(&car);
    // 10 pages, the departure Tournament, and a record and a shard for each of the three placed
    assert_eq!(remaining.len(), 10 + 1 + 3 + 3);
    let finalize = env.finalize_ix(&car, remaining);
    let payer = env.admin.insecure_clone();
    let ixs = [cu_limit(1_400_000), finalize];
    let legacy = legacy_size(&mut env, &ixs, &payer);
    // the lookup table every rider's client can share: the accounts that do not vary
    let fixed: Vec<Pk> = ixs[1].accounts[..14]
        .iter()
        .filter(|m| !m.is_signer)
        .map(|m| m.pubkey)
        .collect();
    let v0_fixed = v0_size(&mut env, &ixs, &payer, fixed);
    let table = car.table;
    env.on_base(table, |e| e.send_v0(&ixs, &payer))
        .expect("finalize in one transaction");
    println!(
        "finalize, 100 riders, 3 Jump: {} CU; legacy {legacy} B, v0 with the fixed accounts in a \
         lookup table {v0_fixed} B, v0 with every account in one {} B",
        env.last_cu, env.last_size
    );
    assert!(env.last_cu < 200_000, "fits the default budget");
    assert!(
        env.last_size <= 1_232,
        "one transaction: {} B",
        env.last_size
    );
    assert!(v0_fixed <= 1_232, "one transaction: {v0_fixed} B");
    assert!(legacy <= 1_232, "even a legacy transaction: {legacy} B");
    // 5,000 TXP: riders 2, 1, 0 (last off first) get 3,000 / 1,250 / 750
    let txp = txps(&env, &riders);
    assert_eq!((txp[2], txp[1], txp[0]), (3_000, 1_250, 750));
    assert_eq!(txp.iter().sum::<u64>(), 5_000);
    assert_burned(&env, &riders);
}

#[test]
fn finalize_twice_fails_and_changes_nothing() {
    let (mut env, car, riders) = riding(draw_where(|r| r.crash_ms >= 30_000));
    env.at_ride(car.table, 12.0);
    env.jump(car.table, &riders[CY]).expect("jump");
    end_by_signal(&mut env, &car);
    env.reveal(&car).expect("reveal");
    let remaining = env.finalize_remaining(&car);
    let finalize = env.finalize_ix(&car, remaining);
    let payer = env.admin.insecure_clone();
    let table = car.table;
    let send = |e: &mut Env| {
        e.on_base(table, |e| {
            e.send_v0(&[cu_limit(1_400_000), finalize.clone()], &payer)
        })
    };
    send(&mut env).expect("finalize");
    let gemas: Vec<u64> = riders.iter().map(|p| env.gemas(p)).collect();
    let txp = txps(&env, &riders);
    assert_eq!(txp, vec![0, 0, 250, 0, 0]);
    assert!(send(&mut env).is_err(), "the receipt and the car are gone");
    assert_eq!(
        riders.iter().map(|p| env.gemas(p)).collect::<Vec<_>>(),
        gemas
    );
    assert_eq!(txps(&env, &riders), txp);
    assert_eq!(env.stage(&car), ManyStage::Closed);
}

#[test]
fn a_step_off_before_departure_gives_the_gema_back_and_the_budget_counts_the_seats_aboard() {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 6);
    let first = env.core_car(&car).inner.first_min_at();
    env.step_off(&riders[BEN], &car).expect("step off");
    assert_eq!(
        env.gemas(&riders[BEN]),
        START_GEMAS,
        "the Gema is back at once"
    );
    assert_eq!(env.core_car(&car).inner.seated, 5);
    env.set_time(first + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    assert_eq!(env.stage(&car), ManyStage::Departed);
    assert_eq!(env.core_car(&car).inner.aboard, 5);
    env.start_ride(&car).expect("start");
    env.callback(car.table, draw_where(|r| r.crash_ms >= 30_000))
        .expect("draw");
    env.at_ride(car.table, 12.0);
    env.jump(car.table, &riders[DEE]).expect("jump");
    end_by_signal(&mut env, &car);
    // five Gemas aboard: 250 TXP for Dee alone, not 300 as six would give
    let txp = settle_txp(&mut env, &car, &riders);
    assert_eq!(txp[DEE], 250);
    assert_eq!(txp.iter().sum::<u64>(), 250);
    assert_eq!(env.gemas(&riders[BEN]), START_GEMAS, "Ben was never aboard");
    for (i, p) in riders.iter().enumerate().filter(|(i, _)| *i != BEN) {
        assert_eq!(env.gemas(p), START_GEMAS - flow::ONE_GEMA, "rider {i}");
    }
}

#[test]
fn nobody_jumping_refunds_every_page_and_gives_no_txp() {
    let (mut env, car, riders) = riding(draw_where(|r| r.crash_ms < 40_000));
    end_by_signal(&mut env, &car);
    assert_eq!(env.table(car.table).outcome, OUTCOME_REFUND);
    env.finalize(&car).expect("finalize");
    assert_eq!(env.stage(&car), ManyStage::Refunding);
    for p in &riders {
        assert_eq!(env.gemas(p), START_GEMAS - flow::ONE_GEMA, "not paid yet");
    }
    env.pay_pages(&car);
    assert_eq!(env.stage(&car), ManyStage::Closed);
    assert_refunded(&env, &riders);
}

#[test]
fn start_ride_is_refused_once_a_full_ride_could_not_settle_before_the_refund_time() {
    let mut env = Env::new(2);
    let (car, _) = boarded(&mut env, 5);
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    let last_start =
        env.core_car(&car).inner.refund_after() - railcar::state::START_CUTOFF_MARGIN_SECS - 1;
    // the margin is the longest ride (10 minutes) and ten minutes to finish it
    assert_eq!(railcar::state::START_CUTOFF_MARGIN_SECS, 20 * 60);
    env.set_time(last_start + 1);
    let err = env.start_ride(&car).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::CarPastDeadline));
    env.set_time(last_start);
    env.start_ride(&car)
        .expect("a second earlier it still rides");
}

// =========================================================================================
// Tables and the result
// =========================================================================================

/// Five more riders board the next car through the Queue and it leaves.
fn next_departed(env: &mut Env) -> Car {
    next_departed_with_riders(env).0
}

fn next_departed_with_riders(env: &mut Env) -> (Car, Vec<Person>) {
    let (car, riders) = boarded(env, 5);
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    (car, riders)
}

#[test]
fn a_table_takes_its_next_car_only_after_core_froze_the_last_one() {
    let draw = draw_where(|r| r.crash_ms >= 30_000);
    let (mut env, car0, riders) = riding(draw);
    let car1 = next_departed(&mut env);
    let car2 = next_departed(&mut env);
    assert_eq!(
        (car1.table, car2.table),
        (railcar::table_address(1), car0.table)
    );
    // car 2 shares Table 0 with car 0, still riding
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::WrongPhase));
    env.at_ride(car0.table, 12.0);
    env.jump(car0.table, &riders[ANA]).expect("jump");
    end_by_signal(&mut env, &car0);
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::PreviousNotFrozen));
    env.finalize(&car0).expect("finalize car 0");
    env.start_ride(&car2).expect("Table 0 takes car 2");
    let t = env.table(car2.table);
    assert_eq!(
        (t.car_no(), t.phase, t.seated, t.jumps),
        (2, PHASE_DRAWING, 5, 0)
    );
    env.start_ride(&car1).expect("Table 1 takes car 1");
}

/// Legacy Tables (no `deadline_abs` recorded) reuse themselves without a receipt once the next car
/// departed this long after the ride ended: core keeps a receipt 14 days (`RECEIPT_KEEP_SECS`),
/// less an hour.
const TABLE_REUSE_SECS: i64 = 14 * 86_400 - 3_600;
const DAY: i64 = 86_400;

/// Car 0's ride over with one Jump, nobody finalizing it: no receipt, its Match still Departed.
fn over_unsettled() -> (Env, Car, Vec<Person>) {
    let draw = draw_where(|r| r.crash_ms >= 30_000);
    let (mut env, car0, riders) = riding(draw);
    env.at_ride(car0.table, 12.0);
    env.jump(car0.table, &riders[ANA]).expect("jump");
    end_by_signal(&mut env, &car0);
    (env, car0, riders)
}

/// The time from which core refuses the car's result (and its Table's next car needs no receipt).
fn deadline_of(env: &Env, car: &Car) -> i64 {
    env.core_car(car).inner.refund_after()
}

#[test]
fn a_table_whose_receipt_core_reclaimed_takes_its_next_car() {
    let (mut env, car0, _) = over_unsettled();
    env.settle(&car0);
    assert_eq!(env.stage(&car0), ManyStage::Closed);
    assert_eq!(
        env.table(car0.table).deadline_abs(),
        deadline_of(&env, &car0),
        "the Table keeps its car's core settle cutoff"
    );
    let err = env.close_receipt(&car0).unwrap_err();
    assert_eq!(
        code(&err),
        6000 + tesoro_core::error::TesoroError::ReceiptTooYoung as u32
    );
    env.set_time(env.now + 14 * DAY + 1);
    env.close_receipt(&car0).expect("core reclaims the receipt");
    assert!(env.svm.get_account(&s(receipt(car0.tesoro))).is_none());
    // the Table sits over with no receipt to show; its next car boards and leaves, a week past
    // car 0's deadline
    let car1 = next_departed(&mut env);
    let (car2, riders2) = next_departed_with_riders(&mut env);
    assert_eq!(car2.table, car0.table);
    env.start_ride(&car2)
        .expect("Table 0 takes car 2: car 0 is past settling");
    let t = env.table(car2.table);
    assert_eq!(
        (t.car_no(), t.phase, t.seated, t.jumps, t.over_at()),
        (2, PHASE_DRAWING, 5, 0, 0)
    );
    assert_eq!(t.deadline_abs(), deadline_of(&env, &car2));
    env.callback(car2.table, draw_where(|r| r.crash_ms >= 30_000))
        .expect("draw");
    env.at_ride(car2.table, 12.0);
    env.jump(car2.table, &riders2[0]).expect("jump");
    end_by_signal(&mut env, &car2);
    env.settle(&car2);
    assert_eq!(env.stage(&car2), ManyStage::Closed);
    env.start_ride(&car1).expect("Table 1 takes car 1");
}

#[test]
fn a_table_with_no_receipt_waits_for_a_car_that_left_past_its_last_cars_deadline() {
    let (mut env, car0, riders) = over_unsettled();
    let d0 = deadline_of(&env, &car0);
    // cars 1 and 2 leave two hours before car 0's settle cutoff
    env.set_time(d0 - 2 * 3_600);
    let car1 = next_departed(&mut env);
    let (car2, riders2) = next_departed_with_riders(&mut env);
    assert_eq!(
        (car1.table, car2.table),
        (railcar::table_address(1), car0.table)
    );
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::PreviousNotFrozen));
    // car 2 left (base time) before car 0's cutoff, and that is what counts
    let last_start = deadline_of(&env, &car2) - railcar::state::START_CUTOFF_MARGIN_SECS;
    env.set_time(last_start - 60);
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::PreviousNotFrozen));
    // car 2 itself too near its deadline: a ride could not settle, so it never rides
    env.set_time(last_start);
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::CarPastDeadline));
    env.set_time(deadline_of(&env, &car2));
    for (car, people) in [(&car2, &riders2), (&car0, &riders)] {
        env.refund_car(car).expect("core's anyone-refund");
        env.pay_pages(car);
        assert_refunded(&env, people);
    }
    // car 1 left with car 2 and is as old: its Table is free, and still it never rides
    let err = env.start_ride(&car1).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::CarPastDeadline));
}

#[test]
fn a_legacy_table_frees_on_the_cars_departure_time_not_on_the_rollup_clock() {
    let (mut env, car0, _) = over_unsettled();
    let d0 = deadline_of(&env, &car0);
    // a Table from before the deadline was recorded
    env.patch_table(car0.table, |t| t.set_deadline_abs(0));
    env.set_time(d0 + DAY / 2);
    let car1 = next_departed(&mut env);
    let car2 = next_departed(&mut env);
    // a rollup clock that read two weeks past the ride by the time car 2 starts frees nothing by
    // itself: car 2 left a day and a half after the ride, short of the two weeks the legacy rule
    // asks of its departure
    let departed2 = env.core_car(&car2).inner.departed_at();
    env.patch_table(car0.table, |t| {
        t.set_over_at(departed2 - TABLE_REUSE_SECS + 100)
    });
    env.set_time(departed2 + 200);
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::PreviousNotFrozen));
    // with car 0's deadline known, car 2's departure after it is proof enough
    env.patch_table(car0.table, |t| t.set_deadline_abs(d0));
    env.start_ride(&car2)
        .expect("Table 0 takes car 2 once car 0's deadline is known");
    env.start_ride(&car1).expect("Table 1 takes car 1");
}

#[test]
fn a_legacy_table_frees_two_weeks_after_its_ride_by_the_next_cars_departure() {
    let (mut env, car0, _) = over_unsettled();
    let over_at = env.table(car0.table).over_at();
    env.patch_table(car0.table, |t| t.set_deadline_abs(0));
    env.set_time(over_at + TABLE_REUSE_SECS - 2 * COUNTDOWN_SECS - 1);
    let car1 = next_departed(&mut env);
    let car2 = next_departed(&mut env);
    assert_eq!(env.now, over_at + TABLE_REUSE_SECS - 1);
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::PreviousNotFrozen));
    // a Table that never recorded when its ride ended shows no age either
    env.patch_table(car0.table, |t| t.set_over_at(0));
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::PreviousNotFrozen));
    env.patch_table(car0.table, |t| t.set_over_at(over_at));
    env.start_ride(&car1).expect("Table 1 takes car 1");
    // car 2 left a second too early: core refunds it a day after it left; car 3 (Table 1) and
    // car 4 (Table 0) leave in time
    env.set_time(over_at + TABLE_REUSE_SECS + DAY);
    env.refund_car(&car2)
        .expect("core refunds the car that left too early");
    env.pay_pages(&car2);
    env.skip_car(&car2).expect("Table 0 passes car 2 over");
    let _car3 = next_departed(&mut env);
    let car4 = next_departed(&mut env);
    assert_eq!(car4.table, car0.table);
    env.start_ride(&car4)
        .expect("Table 0 takes car 4, which left two weeks after the ride");
}

#[test]
fn a_refund_receipt_from_before_the_rides_end_does_not_hold_the_table_once_reclaimed() {
    let draw = draw_where(|r| r.crash_ms >= 30_000);
    let (mut env, car0, riders) = riding(draw);
    let d0 = deadline_of(&env, &car0);
    // the ride stalls on the rollup; a day after departure core refunds the car
    let departed = env.core_car(&car0).inner.departed_at();
    env.set_time(departed + DAY);
    env.refund_car(&car0).expect("core's anyone-refund");
    env.pay_pages(&car0);
    assert_refunded(&env, &riders);
    // two weeks later a late signal ends the ride on the Table; the day after, the receipt goes
    env.set_time(departed + 14 * DAY);
    env.signal(car0.table).expect("late signal");
    assert_eq!(env.table(car0.table).phase, PHASE_OVER);
    env.set_time(departed + 15 * DAY + 1);
    env.close_receipt(&car0)
        .expect("core reclaims the refund receipt");
    assert!(env.now > d0);
    let car1 = next_departed(&mut env);
    let car2 = next_departed(&mut env);
    env.start_ride(&car2)
        .expect("Table 0 takes car 2: car 0 is past settling, whenever its ride ended");
    env.start_ride(&car1).expect("Table 1 takes car 1");
}

#[test]
fn finalize_needs_the_cars_own_finished_table_and_all_its_pages() {
    let draw = draw_where(|r| r.crash_ms >= 30_000);
    let (mut env, car, riders) = riding(draw);
    // base still holds the Table as it was before the ride
    let err = env.finalize(&car).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::BadTable));
    env.at_ride(car.table, 12.0);
    env.jump(car.table, &riders[ANA]).expect("jump");
    // a commit of the ride in progress is not a result either
    env.commit_standin(car.table);
    let err = env.finalize(&car).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::BadTable));
    end_by_signal(&mut env, &car);
    env.reveal(&car).expect("reveal");
    let err = env.finalize_with(&car, vec![]).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::PagesMissing));
    env.finalize(&car).expect("finalize");
    assert_eq!(env.stage(&car), ManyStage::Closed);
}

#[test]
fn the_ride_is_revealed_once_after_impact_and_finalize_waits_for_it() {
    let draw = draw_where(|r| r.crash_ms >= 30_000);
    let (mut env, car, riders) = riding(draw);
    // the committed Table still holds the ride before it: nothing to reveal
    let err = env.reveal(&car).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::BadTable));
    env.at_ride(car.table, 12.0);
    env.jump(car.table, &riders[ANA]).expect("jump");
    env.brake(car.table, &riders[BEN]).ok();
    // a commit of the ride in progress is not a finished ride either
    env.commit_standin(car.table);
    let err = env.reveal(&car).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::BadTable));
    env.at_ride(car.table, 20.0);
    env.jump(car.table, &riders[BEN]).expect("jump");
    end_by_signal(&mut env, &car);
    // finalize refuses a ride nobody revealed
    let pages = env.page_metas(&car);
    let err = env.finalize_with(&car, pages).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::NotRevealed));
    env.reveal(&car).expect("reveal");
    let (e, _) = env.revealed();
    let id = env.core_car(&car).inner.id();
    assert_eq!(
        (e.opener.to_bytes(), e.n, e.car_no, e.tesoro_match),
        (id.opener, id.n, car.no, car.tesoro)
    );
    let t = env.table(car.table);
    assert_eq!(e.draw, t.reveal_draw);
    assert_eq!(e.seats.len(), 5);
    for (s, ts) in e.seats.iter().zip(&t.seats[..5]) {
        assert_eq!(
            (s.seat, s.order, s.jump_ms, s.player.to_bytes()),
            (ts.seat, ts.order, ts.jump_ms(), ts.account)
        );
        assert_eq!(ts.refund(), 0, "no Early-jump refund");
    }
    assert_eq!(
        e.brakes.iter().map(|b| (b.seat, b.ms)).collect::<Vec<_>>(),
        t.seats[..5]
            .iter()
            .filter_map(|s| s.brake_ms().map(|ms| (s.seat, ms)))
            .collect::<Vec<_>>()
    );
    // once per car
    let err = env.reveal(&car).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::AlreadyRevealed));
    env.finalize(&car).expect("finalize");
    assert_eq!(env.stage(&car), ManyStage::Closed);
}

#[test]
fn a_table_passes_over_a_car_that_will_never_ride() {
    let mut env = Env::new(2);
    // car 0 (Table 0): its only rider steps off; once boarding ends anyone refunds the empty car
    // (nobody to pay back, so it closes) and then closes its account
    let ana = env.rider();
    let car0 = env.queue(&ana).expect("open");
    env.step_off(&ana, &car0).expect("step off");
    let ends = env.core_car(&car0).inner.boarding_ends();
    env.set_time(ends);
    env.refund_car(&car0).expect("refund the empty car");
    assert_eq!(env.stage(&car0), ManyStage::Closed);
    let close = ix(
        tesoro_core::ID,
        tesoro_core::accounts::CloseManySeatMatch {
            caller: a(env.admin.pubkey()),
            match_state: car0.tesoro,
            payer: ana.key,
        },
        tesoro_core::instruction::CloseManySeatMatch {},
        vec![],
    );
    let admin = env.admin.insecure_clone();
    env.send(&[close], &admin, &[]).expect("close empty car");
    let car1 = next_departed(&mut env);
    let car2 = next_departed(&mut env);
    assert_eq!((car1.no, car2.no), (1, 2));
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::WrongCar));
    let skip = ix(
        railcar::ID,
        railcar::accounts::SkipCar {
            caller: a(admin.pubkey()),
            table: car0.table,
            config: config_addr(),
            car: car0.key,
            match_state: car0.tesoro,
            receipt: receipt(car0.tesoro),
        },
        railcar::instruction::SkipCar {},
        vec![],
    );
    env.send(std::slice::from_ref(&skip), &admin, &[])
        .expect("skip car 0");
    env.start_ride(&car2).expect("car 2 rides");
    // a car still on its way cannot be skipped
    let skip_two = ix(
        railcar::ID,
        railcar::accounts::SkipCar {
            caller: a(admin.pubkey()),
            table: car1.table,
            config: config_addr(),
            car: car1.key,
            match_state: car1.tesoro,
            receipt: receipt(car1.tesoro),
        },
        railcar::instruction::SkipCar {},
        vec![],
    );
    let err = env.send(&[skip_two], &admin, &[]).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::CannotSkip));
}

/// Car 0 (Table 0) emptied and refunded; cars 1 and 2 departed.
/// Table 0 waits at car 0, Table 1 at car 1.
fn tables_waiting_at_cars_zero_and_one() -> (Env, [Car; 3]) {
    let mut env = Env::new(2);
    let ana = env.rider();
    let car0 = env.queue(&ana).expect("open");
    env.step_off(&ana, &car0).expect("step off");
    let ends = env.core_car(&car0).inner.boarding_ends();
    env.set_time(ends);
    env.refund_car(&car0).expect("refund the empty car");
    let car1 = next_departed(&mut env);
    let car2 = next_departed(&mut env);
    assert_eq!((car1.no, car2.no), (1, 2));
    (env, [car0, car1, car2])
}

/// Makes `car` a car of the core before paid entry: its Match is `data` at an address that is
/// not a `["v2", "match", ..]` one, still owned by core (the old core is gone, nothing closes it).
fn make_old_generation(env: &mut Env, car: &Car, data: Vec<u8>) -> Car {
    let old_match = a(env.next_key().pubkey());
    env.svm
        .set_account(
            s(old_match),
            Account {
                lamports: SOL,
                data,
                owner: s(tesoro_core::ID),
                executable: false,
                rent_epoch: 0,
            },
        )
        .expect("old Match");
    let mut c: railcar::state::Car = env.load(car.key);
    c.tesoro_match = old_match;
    env.put(car.key, &c, railcar::ID);
    Car {
        tesoro: old_match,
        ..*car
    }
}

#[test]
fn a_table_passes_over_a_car_of_the_core_before_paid_entry() {
    // the old core's Match record: the same discriminator, another length
    let (mut env, [car0, _, car2]) = tables_waiting_at_cars_zero_and_one();
    let mut old = ManySeatMatch::DISCRIMINATOR.to_vec();
    old.resize(ManySeatMatch::SPACE + 300, 0);
    let old0 = make_old_generation(&mut env, &car0, old);
    let err = env.start_ride(&car2).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::WrongCar));
    env.skip_car(&old0)
        .expect("Table 0 passes the old car over");
    env.start_ride(&car2).expect("car 2 rides");
    // and its Car closes, the rent back to whoever opened it
    env.close_car(&old0).expect("close the old car");
    assert!(env.svm.get_account(&s(old0.key)).is_none());

    // even a record that reads as a current Match, at an address that is not a v2 one
    let (mut env, [car0, _, car2]) = tables_waiting_at_cars_zero_and_one();
    let copy = env.svm.get_account(&s(car2.tesoro)).expect("Match").data;
    let old0 = make_old_generation(&mut env, &car0, copy);
    env.skip_car(&old0)
        .expect("Table 0 passes the old car over");
    env.start_ride(&car2).expect("car 2 rides");
}

#[test]
fn a_car_of_this_core_is_never_passed_over_as_an_old_one() {
    let (mut env, [_, car1, _]) = tables_waiting_at_cars_zero_and_one();
    // car 1 is on its way: its Match is core's, at its v2 address
    let err = env.skip_car(&car1).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::CannotSkip));
    // a Match account that is not core's proves nothing
    let mut foreign = ManySeatMatch::DISCRIMINATOR.to_vec();
    foreign.resize(ManySeatMatch::SPACE + 300, 0);
    let old1 = make_old_generation(&mut env, &car1, foreign);
    let mut acct = env.svm.get_account(&s(old1.tesoro)).expect("Match");
    acct.owner = s(railcar::ID);
    env.svm.set_account(s(old1.tesoro), acct).expect("set");
    let err = env.skip_car(&old1).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::CannotSkip));
    let err = env.close_car(&old1).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::NotFrozen));
}

#[test]
fn an_old_cores_match_closes_only_the_car_that_names_it() {
    let (mut env, [car0, car1, _]) = tables_waiting_at_cars_zero_and_one();
    let mut old = ManySeatMatch::DISCRIMINATOR.to_vec();
    old.resize(ManySeatMatch::SPACE + 300, 0);
    let old0 = make_old_generation(&mut env, &car0, old);
    // car 1 is on its way; car 0's old Match says nothing about it
    let c: railcar::state::Car = env.load(car1.key);
    let close = ix(
        railcar::ID,
        railcar::accounts::CloseCar {
            caller: a(env.oracle.pubkey()),
            car: car1.key,
            car_payer: c.payer,
            receipt: receipt(car1.tesoro),
            match_state: old0.tesoro,
        },
        railcar::instruction::CloseCar {},
        vec![],
    );
    let payer = env.oracle.insecure_clone();
    let err = env.send(&[close], &payer, &[]).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::NotFrozen));
    let skip = ix(
        railcar::ID,
        railcar::accounts::SkipCar {
            caller: a(payer.pubkey()),
            table: car1.table,
            config: config_addr(),
            car: car1.key,
            match_state: old0.tesoro,
            receipt: receipt(car1.tesoro),
        },
        railcar::instruction::SkipCar {},
        vec![],
    );
    let err = env.send(&[skip], &payer, &[]).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::WrongCar));
}

#[test]
fn only_one_car_boards_at_a_time() {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 3);
    let other = env.rider();
    let err = env.open_car(&other).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::CarBoarding));
    assert_eq!(env.config().next_car, 1);
    drop((car, riders));
}

#[test]
fn a_seat_key_jumps_for_its_seat_and_no_other_key_does() {
    let mut env = Env::new(2);
    let riders: Vec<Person> = (0..5).map(|_| env.rider()).collect();
    // Ana boards with a seat key (it co-signs her join); core records it on her seat
    let key = Keypair::new_from_array([240; 32]);
    env.svm.airdrop(&key.pubkey(), SOL).expect("airdrop");
    env.seat_keys
        .insert(riders[ANA].account, key.insecure_clone());
    let mut car = None;
    for p in &riders {
        car = Some(env.queue(p).expect("board"));
    }
    let car = car.expect("a car");
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    env.start_ride(&car).expect("start");
    let seat = env.seat_of(car.table, &riders[ANA]);
    let t = env.table(car.table);
    assert_eq!(
        t.seats[usize::from(seat)].signer,
        key.pubkey().to_bytes(),
        "start_ride copied the seat key core recorded"
    );
    let bens = env.seat_of(car.table, &riders[BEN]);
    assert_eq!(
        t.seats[usize::from(bens)].signer,
        riders[BEN].key.to_bytes()
    );
    env.callback(car.table, draw_where(|r| r.crash_ms >= 30_000))
        .expect("draw");
    env.at_ride(car.table, 15.0);
    let as_key = Person {
        kp: key.insecure_clone(),
        key: a(key.pubkey()),
        account: riders[ANA].account,
    };
    // the key acts for Ana's seat only
    let wrong = env.jump_ix(car.table, &as_key, car.no, bens);
    let err = env.send(&[wrong], &key, &[]).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::NotAPlayer));
    // a stranger's key acts for nobody
    let stranger = Keypair::new_from_array([241; 32]);
    env.svm.airdrop(&stranger.pubkey(), SOL).expect("airdrop");
    let mut not_hers = dup(&as_key);
    not_hers.kp = stranger.insecure_clone();
    not_hers.key = a(stranger.pubkey());
    let i = env.jump_ix(car.table, &not_hers, car.no, seat);
    let err = env.send(&[i], &stranger, &[]).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::NotAPlayer));
    env.jump(car.table, &as_key).expect("the seat key jumps");
    // the wallet still acts for its own seat
    env.at_ride(car.table, 16.0);
    env.jump(car.table, &riders[BEN])
        .expect("Ben's wallet jumps");
    let t = env.table(car.table);
    assert_eq!(
        (
            t.jumps,
            t.seats[usize::from(seat)].order,
            t.seats[usize::from(bens)].order
        ),
        (2, 1, 2)
    );
}

// ==================================================================================// Compute: finalize does not depend on the receipt's bump
// =========================================================================================

/// The canonical bump of the receipt of the first car `wallet` opens.
fn receipt_bump_of_first_car(wallet: &Keypair) -> u8 {
    let account = flow::account_of(a(wallet.pubkey()));
    let car = tpda(&[V2, MATCH_SEED, account.as_ref(), &0u64.to_le_bytes()]);
    APk::find_program_address(&[V2, RECEIPT_SEED, car.as_ref()], &tesoro_core::ID).1
}

/// A wallet whose first car's receipt has a bump at most `max` (256 - max tries to find).
fn wallet_with_receipt_bump_at_most(max: u8) -> Keypair {
    for i in 0u32..1_000_000 {
        let mut seed = [9u8; 32];
        seed[..4].copy_from_slice(&i.to_le_bytes());
        let kp = Keypair::new_from_array(seed);
        if receipt_bump_of_first_car(&kp) <= max {
            return kp;
        }
    }
    panic!("no wallet found");
}

/// A 100-seat ride opened by `opener`: 13 Jumps at 2, 6, ... 50 s, Impact, `finalize`. Returns
/// `finalize`'s compute units and the car's receipt bump.
fn hundred_seat_finalize(opener: Keypair) -> (u64, u8) {
    let mut env = Env::new(2);
    let first = env.rider_from(opener);
    let mut riders = vec![first];
    riders.extend((0..99).map(|_| env.rider()));
    let mut car = None;
    for p in &riders {
        car = Some(env.queue(p).expect("board"));
    }
    let car = car.expect("a car");
    assert_eq!(env.stage(&car), ManyStage::Departed);
    let (_, bump) =
        APk::find_program_address(&[V2, RECEIPT_SEED, car.tesoro.as_ref()], &tesoro_core::ID);
    assert_eq!(
        env.core_car(&car).receipt_bump,
        bump,
        "core stored the canonical bump"
    );
    env.start_ride(&car).expect("start");
    env.callback(car.table, draw_where(|r| r.crash_ms >= 60_000))
        .expect("draw");
    for (k, p) in riders.iter().take(13).enumerate() {
        env.at_ride(car.table, 2.0 + 4.0 * k as f64);
        env.jump(car.table, p).expect("jump");
    }
    end_by_signal(&mut env, &car);
    env.finalize(&car).expect("finalize");
    (env.last_cu, bump)
}

#[test]
fn finalize_costs_the_same_whatever_the_receipt_bump() {
    let easy = (0u32..)
        .map(|i| {
            let mut seed = [8u8; 32];
            seed[..4].copy_from_slice(&i.to_le_bytes());
            Keypair::new_from_array(seed)
        })
        .find(|kp| receipt_bump_of_first_car(kp) == 255)
        .expect("a one-try receipt");
    let hard = wallet_with_receipt_bump_at_most(245);
    let (cu_easy, bump_easy) = hundred_seat_finalize(easy);
    let (cu_hard, bump_hard) = hundred_seat_finalize(hard);
    println!(
        "finalize, 100 seats: {cu_easy} CU (receipt bump {bump_easy}), {cu_hard} CU (receipt bump {bump_hard}, {} tries to find)",
        256 - u32::from(bump_hard)
    );
    assert!(bump_hard <= 245);
    // the same work but for one rider's keys: well under one bump try (about 1,050 CU)
    assert!(
        cu_easy.abs_diff(cu_hard) < 500,
        "finalize depends on the receipt bump: {cu_easy} vs {cu_hard}"
    );
}

// =========================================================================================
// Brakes (ticket 07)
// =========================================================================================

/// A VRF output whose crash point is exactly `crash_ms` (the crash falls as the first word
/// grows; the other words are fixed).
fn draw_with_crash(crash_ms: u32) -> [u8; 32] {
    let with = |w0: u64| {
        let mut d = [0x5Au8; 32];
        d[..8].copy_from_slice(&w0.to_le_bytes());
        d
    };
    let crash = |w0: u64| railcar::engine::ride(&with(w0)).crash_ms;
    let (mut lo, mut hi) = (0u64, u64::MAX);
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if crash(mid) > crash_ms {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    assert_eq!(crash(lo), crash_ms, "no draw gives {crash_ms} ms");
    with(lo)
}

/// Five riders on a running ride, every Brake seat bound.
fn braking(draw: [u8; 32]) -> (Env, Car, Vec<Person>) {
    let (mut env, car, riders) = riding(draw);
    env.bind_all(car.table, &riders);
    assert_eq!(env.table(car.table).brakes_bound, 5);
    (env, car, riders)
}

#[test]
fn the_spec_brake_example_moves_the_wall_and_orders_the_jumps() {
    let (mut env, car, riders) = braking(draw_with_crash(52_000));
    env.at_ride(car.table, 48.0);
    env.brake(car.table, &riders[ANA]).expect("Ana Brakes");
    env.at_ride(car.table, 50.0);
    env.jump(car.table, &riders[BEN]).expect("Ben Jumps");
    // without the Brake the wall was here
    env.at_ride(car.table, 52.0);
    env.signal(car.table).expect("signal");
    assert_eq!(env.table(car.table).phase, PHASE_RIDING);
    env.at_ride(car.table, 53.0);
    env.jump(car.table, &riders[ANA])
        .expect("Ana Jumps in time");
    env.at_ride(car.table, 54.49);
    env.signal(car.table).expect("signal");
    assert_eq!(env.table(car.table).phase, PHASE_RIDING);
    env.at_ride(car.table, 54.5);
    env.signal(car.table).expect("the wall at 54.5 s");
    let t = env.table(car.table);
    assert_eq!((t.phase, t.over_ms()), (PHASE_OVER, 54_500));
    let order = |p: &Person| t.seats[usize::from(env.seat_of(car.table, p))].order;
    assert_eq!((order(&riders[BEN]), order(&riders[ANA])), (1, 2));
    // two off: Ana last, 70% of 250 TXP; Ben 30%
    assert_eq!(settle_txp(&mut env, &car, &riders), vec![175, 75, 0, 0, 0]);
    assert_burned(&env, &riders);
}

#[test]
fn overlapping_brakes_extend_the_slow_period() {
    let (mut env, car, riders) = braking(draw_with_crash(52_000));
    env.at_ride(car.table, 40.0);
    env.brake(car.table, &riders[ANA]).expect("Ana");
    env.at_ride(car.table, 42.0);
    env.brake(car.table, &riders[CY]).expect("Cy, during Ana's");
    // slow 40-50 s: the car is at 45 s of track at 50 s, the wall 7 s on
    env.at_ride(car.table, 56.99);
    env.signal(car.table).expect("signal");
    assert_eq!(env.table(car.table).phase, PHASE_RIDING);
    env.at_ride(car.table, 57.0);
    env.signal(car.table).expect("impact");
    assert_eq!(env.table(car.table).over_ms(), 57_000);
}

#[test]
fn an_early_jump_after_a_brake_still_gives_no_txp() {
    let (mut env, car, riders) = braking(draw_with_crash(80_000));
    env.at_ride(car.table, 15.0);
    env.brake(car.table, &riders[ANA]).expect("brake");
    // 21 s on the clock, 18.5 s of track: wherever the Jump lands, nothing comes back
    env.at_ride(car.table, 21.0);
    env.jump(car.table, &riders[BEN]).expect("Ben");
    for (who, secs) in [(CY, 60.0), (DEE, 61.0), (EVE, 62.0)] {
        env.at_ride(car.table, secs);
        env.jump(car.table, &riders[who]).expect("jump");
    }
    end_by_signal(&mut env, &car);
    // Ana and Ben, off early, get nothing; Eve, last off, 151, Dee 62, Cy 37
    assert_eq!(settle_txp(&mut env, &car, &riders), vec![0, 0, 37, 62, 151]);
    assert_burned(&env, &riders);
}

#[test]
fn a_second_brake_or_one_after_jumping_counts_for_nothing() {
    let (mut env, car, riders) = braking(draw_with_crash(52_000));
    env.at_ride(car.table, 30.0);
    env.jump(car.table, &riders[BEN]).expect("Ben off");
    env.at_ride(car.table, 40.0);
    env.brake(car.table, &riders[ANA]).expect("Ana");
    let once = env.vault(car.table);
    env.at_ride(car.table, 42.0);
    env.brake(car.table, &riders[ANA])
        .expect("accepted, so that a simulation cannot tell");
    env.brake(car.table, &riders[BEN])
        .expect("accepted from off the car too");
    let v = env.vault(car.table);
    assert_eq!(
        (v.press_count, v.slow_end_ms, v.slow_total_ms),
        (once.press_count, once.slow_end_ms, once.slow_total_ms)
    );
    assert_eq!(railcar::ride::impact_ms(&v), 54_500);
    let ben = env.seat_of(car.table, &riders[BEN]);
    assert_eq!(env.brake_seat(car.table, ben).used, 0);
}

#[test]
fn a_brake_changes_no_public_byte_and_only_the_players_own_brake_seat() {
    let (mut env, car, riders) = braking(draw_with_crash(110_000));
    // after the false screws, before the screws: no Tell moves in this window
    env.at_ride(car.table, 20.0);
    env.signal(car.table).expect("signal");
    // a signal in the Brake's own slot first: what any page's signal leaves there (the Tells and the outage pace mark,
    // ticket 08) is what the Brake's tick must leave too
    env.at_ride(car.table, 30.0);
    env.signal(car.table).expect("signal");
    let ana = env.seat_of(car.table, &riders[ANA]);
    let bytes = |e: &Env, k: APk| e.svm.get_account(&s(k)).expect("account").data;
    let public_before = bytes(&env, car.table);
    let seats_before: Vec<Vec<u8>> = (0..5)
        .map(|i| bytes(&env, railcar::brake_seat_address(&car.table, i).0))
        .collect();
    env.brake(car.table, &riders[ANA]).expect("brake");
    assert_eq!(
        bytes(&env, car.table),
        public_before,
        "the Table is unchanged"
    );
    for i in 0..5u8 {
        let after = bytes(&env, railcar::brake_seat_address(&car.table, i).0);
        assert_eq!(
            after != seats_before[usize::from(i)],
            i == ana,
            "Brake seat {i}"
        );
    }
    let mine = env.brake_seat(car.table, ana);
    assert_eq!((mine.used, mine.press_ms), (1, 30_000));
    // a tick without the Brake leaves the Table as a signal in its slot would
    env.at_ride(car.table, 31.0);
    env.signal(car.table).expect("signal");
    let public_before = bytes(&env, car.table);
    env.tick(car.table, &riders[BEN], false).expect("tick");
    assert_eq!(bytes(&env, car.table), public_before);
}

#[test]
fn the_revealed_table_lets_the_engine_recompute_the_whole_ride() {
    let draw = draw_with_crash(70_000);
    let (mut env, car, riders) = braking(draw);
    let ana = env.seat_of(car.table, &riders[ANA]);
    for (who, secs) in [(ANA, 10.0), (CY, 12.0), (DEE, 60.0)] {
        env.at_ride(car.table, secs);
        env.brake(car.table, &riders[who]).expect("brake");
    }
    let t = env.table(car.table);
    assert_eq!(
        (t.revealed, t.reveal_draw),
        (0, [0; 32]),
        "nothing shown yet"
    );
    assert!(t.seats[..5].iter().all(|s| s.brake_ms().is_none()));
    for (who, secs) in [(BEN, 5.0), (ANA, 20.0), (EVE, 40.0), (CY, 61.0)] {
        env.at_ride(car.table, secs);
        env.jump(car.table, &riders[who]).expect("jump");
    }
    end_by_signal(&mut env, &car);
    // base's committed copy: the draw and every Brake are public
    let t = env.on_base(car.table, |e| {
        let d = e.svm.get_account(&s(car.table)).expect("base").data;
        *bytemuck::from_bytes::<Table>(&d[8..Table::SPACE])
    });
    assert_eq!((t.revealed, t.reveal_draw), (1, draw));
    assert_eq!(t.seats[usize::from(ana)].brake_ms(), Some(10_000));
    let mut brakes: Vec<u32> = t.seats[..5].iter().filter_map(|s| s.brake_ms()).collect();
    brakes.sort_unstable();
    assert_eq!(brakes, vec![10_000, 12_000, 60_000]);
    let r = railcar::engine::ride(&t.reveal_draw);
    assert_eq!(railcar::engine::impact_ms(&brakes, r.crash_ms), t.over_ms());
    assert!(t.seats[..5].iter().all(|s| s.refund() == 0));
    assert_eq!(
        t.rules,
        railcar::state::RULES_PAID_ENTRY,
        "the rules the car left under"
    );
    env.settle(&car);
}

#[test]
fn ticks_need_their_seat_bound_and_a_repeat_bind_does_nothing() {
    let (mut env, car, riders) = riding(draw_with_crash(60_000));
    env.at_ride(car.table, 5.0);
    let ana = env.seat_of(car.table, &riders[ANA]);
    env.brake_seat_standin(car.table, ana);
    let err = env.tick(car.table, &riders[ANA], false).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::WrongPhase));
    // binding takes the seat's own core Account only
    let ben_account = dup(&riders[BEN]);
    let wrong = env.bind_ix(car.table, &ben_account, car.no, ana);
    let payer = env.oracle.insecure_clone();
    let err = env.send(&[wrong], &payer, &[]).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::NotAPlayer));
    env.bind(car.table, &riders[ANA]).expect("bind");
    let seat = env.brake_seat(car.table, ana);
    assert!(seat.bound_to(car.no));
    env.tick(car.table, &riders[ANA], false).expect("tick");
    // a Brake before every seat is bound counts for nothing
    env.brake(car.table, &riders[ANA]).expect("accepted");
    assert_eq!(env.brake_seat(car.table, ana).used, 0);
    env.bind_all(car.table, &riders[1..]);
    env.at_ride(car.table, 6.0);
    env.brake(car.table, &riders[ANA]).expect("brake");
    assert_eq!(env.brake_seat(car.table, ana).used, 1);
    // binding again on this ride changes nothing (Ana keeps her used Brake)
    env.bind(car.table, &riders[ANA]).expect("repeat bind");
    assert_eq!(
        (
            env.brake_seat(car.table, ana).used,
            env.table(car.table).brakes_bound
        ),
        (1, 5)
    );
}

#[test]
fn the_ride_ends_by_ten_minutes() {
    let (mut env, car, _riders) = riding(draw_with_crash(60_000));
    // no 100 Brakes reach ten minutes, so the Vault is written past what a draw gives
    let key = vault_addr(car.table);
    let mut v = env.vault(car.table);
    v.crash_ms = 700_000;
    env.put(key, &v, railcar::ID);
    env.at_ride(car.table, 599.99);
    env.signal(car.table).expect("signal");
    assert_eq!(env.table(car.table).phase, PHASE_RIDING);
    env.at_ride(car.table, 600.0);
    env.signal(car.table).expect("the cap");
    let t = env.table(car.table);
    assert_eq!((t.phase, t.over_ms()), (PHASE_OVER, 600_000));
}

/// Private state of the ride: the Vault and every Brake seat.
fn private_state(env: &Env, table: APk) -> Vec<(Pk, Account)> {
    let mut keys = vec![s(vault_addr(table))];
    keys.extend((0..5).map(|i| s(railcar::brake_seat_address(&table, i).0)));
    keys.into_iter()
        .map(|k| (k, env.svm.get_account(&k).expect("account")))
        .collect()
}

fn restore(env: &mut Env, state: &[(Pk, Account)]) {
    for (k, acc) in state {
        env.svm.set_account(*k, acc.clone()).expect("restore");
    }
}

/// Puts the public Table back as it was: the variants differ only in private state (the outage pace mark a tick
/// moves, ticket 08, follows the timing of observations, never a Brake).
fn restore_public(env: &mut Env, table: APk, public: &[u8]) {
    let mut acc = env.svm.get_account(&s(table)).expect("table");
    acc.data = public.to_vec();
    env.svm.set_account(s(table), acc).expect("restore table");
}

#[test]
fn compute_is_the_same_whatever_the_brakes_are() {
    let (mut env, car, riders) = braking(draw_where(|r| r.crash_ms >= 70_000));
    let table = car.table;
    // every false screw is behind and no screw yet: the public Table stays as it is below
    env.at_ride(table, 20.0);
    env.signal(table).expect("signal");
    let none = private_state(&env, table);
    let public = env.svm.get_account(&s(table)).expect("table").data;
    let mut variants = vec![("no Brake", none.clone())];
    let brakes = |env: &mut Env, secs: f64, who: &[usize]| {
        restore(env, &none);
        env.at_ride(table, secs);
        for &w in who {
            env.brake(table, &riders[w]).expect("brake");
        }
        private_state(env, table)
    };
    variants.push(("Ben's Brake over", brakes(&mut env, 20.0, &[BEN])));
    variants.push(("Ben's Brake on", brakes(&mut env, 30.0, &[BEN])));
    variants.push((
        "four Brakes on",
        brakes(&mut env, 30.0, &[BEN, CY, DEE, EVE]),
    ));
    variants.push(("Ana Braked", brakes(&mut env, 30.0, &[ANA])));
    let ana = env.seat_of(table, &riders[ANA]);
    let car_no = env.table(table).car_no();
    let kp = riders[ANA].kp.insecure_clone();
    let oracle = env.oracle.insecure_clone();
    let (fee, context, magic) = env.magic_accounts();
    let signal = ix(
        railcar::ID,
        railcar::accounts::Signal {
            caller: a(oracle.pubkey()),
            table,
            vault: vault_addr(table),
            sponsor: sponsor_addr(),
            magic_fee_vault: fee,
            magic_context: context,
            magic_program: magic,
        },
        railcar::instruction::Signal {},
        vec![],
    );
    for secs in [30.0, 30.01, 34.99, 35.0, 35.01, 49.99, 50.0, 50.01, 60.0] {
        let mut seen: Vec<(&str, [u64; 3])> = Vec::new();
        for (name, state) in &variants {
            restore(&mut env, state);
            restore_public(&mut env, table, &public);
            assert_eq!(
                env.svm.get_account(&s(table)).expect("table").data,
                public,
                "same public Table"
            );
            env.at_ride(table, secs);
            let tick = |brake| env.tick_ix(table, &riders[ANA], car_no, ana, brake);
            let (with, without) = (tick(true), tick(false));
            let cu = [
                env.simulate_cu(std::slice::from_ref(&signal), &oracle),
                env.simulate_cu(&[without], &kp),
                env.simulate_cu(&[with], &kp),
            ];
            seen.push((name, cu));
        }
        println!("{secs} s: {seen:?}");
        let first = seen[0].1;
        for (name, cu) in &seen {
            assert_eq!(*cu, first, "{secs} s, {name} vs {}", seen[0].0);
        }
        assert_eq!(
            first[1], first[2],
            "{secs} s: a tick with and without the Brake"
        );
    }
}

/// Decisions Q39: nobody may learn during the ride that the bolt or the sparks will not come. The Vault of a ride
/// that shows both is copied with one or both Tells taken out. Around each Tell's position and up to the wall a
/// signal and a tick cost the same compute units in all four copies, starting from the same public Table.
#[test]
fn compute_is_the_same_whether_a_tell_shows_or_not() {
    use railcar::engine::NEVER_MS;
    let (mut env, car, riders) = braking(draw_where(|r| {
        r.crash_ms >= 70_000 && r.bolt_at_ms.is_some() && r.spark_at_ms.is_some()
    }));
    let table = car.table;
    env.at_ride(table, 20.0);
    env.signal(table).expect("signal");
    let shown = private_state(&env, table);
    let public = env.svm.get_account(&s(table)).expect("table").data;
    let whole = env.vault(table);
    let mut variants = vec![("both show", shown.clone())];
    for (name, bolt, sparks) in [
        ("no bolt", false, true),
        ("no sparks", true, false),
        ("screws only", false, false),
    ] {
        restore(&mut env, &shown);
        let mut v = env.vault(table);
        if !bolt {
            v.bolt_at_ms = NEVER_MS;
        }
        if !sparks {
            v.spark_at_ms = NEVER_MS;
        }
        let len = env
            .svm
            .get_account(&s(vault_addr(table)))
            .expect("vault")
            .data
            .len();
        env.put(vault_addr(table), &v, railcar::ID);
        assert_eq!(
            env.svm
                .get_account(&s(vault_addr(table)))
                .expect("vault")
                .data
                .len(),
            len,
            "the Vault keeps its size"
        );
        variants.push((name, private_state(&env, table)));
    }
    let ana = env.seat_of(table, &riders[ANA]);
    let car_no = env.table(table).car_no();
    let kp = riders[ANA].kp.insecure_clone();
    let oracle = env.oracle.insecure_clone();
    let (fee, context, magic) = env.magic_accounts();
    let signal = ix(
        railcar::ID,
        railcar::accounts::Signal {
            caller: a(oracle.pubkey()),
            table,
            vault: vault_addr(table),
            sponsor: sponsor_addr(),
            magic_fee_vault: fee,
            magic_context: context,
            magic_program: magic,
        },
        railcar::instruction::Signal {},
        vec![],
    );
    let (bolt, sparks, wall) = (whole.bolt_at_ms, whole.spark_at_ms, whole.crash_ms);
    for ms in [
        whole.screw_at_ms + 500,
        bolt - 100,
        bolt,
        bolt + 100,
        sparks - 100,
        sparks,
        sparks + 100,
        wall - 100,
    ] {
        let mut seen: Vec<(&str, [u64; 3])> = Vec::new();
        for (name, state) in &variants {
            restore(&mut env, state);
            restore_public(&mut env, table, &public);
            env.at_ms(table, ms);
            let tick = |brake| env.tick_ix(table, &riders[ANA], car_no, ana, brake);
            let (with, without) = (tick(true), tick(false));
            let cu = [
                env.simulate_cu(std::slice::from_ref(&signal), &oracle),
                env.simulate_cu(&[without], &kp),
                env.simulate_cu(&[with], &kp),
            ];
            seen.push((name, cu));
        }
        println!("{ms} ms: {seen:?}");
        let first = seen[0].1;
        for (name, cu) in &seen {
            assert_eq!(*cu, first, "{ms} ms, {name} vs {}", seen[0].0);
        }
    }
}

#[test]
fn a_hundred_brakes_and_ninety_nine_jumps_end_inside_one_default_transaction() {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 100);
    env.start_ride(&car).expect("start");
    env.callback(car.table, draw_where(|r| r.crash_ms >= 60_000))
        .expect("draw");
    env.bind_all(car.table, &riders);
    println!("bind_brake: {} CU", env.last_cu);
    for (k, p) in riders.iter().enumerate() {
        env.at_ride(car.table, 1.0 + 0.05 * k as f64);
        env.brake(car.table, p).expect("brake");
    }
    println!("tick with a Brake, 100th: {} CU", env.last_cu);
    assert_eq!(env.vault(car.table).press_count, 100);
    for (k, p) in riders.iter().take(99).enumerate() {
        env.at_ride(car.table, 7.0 + k as f64);
        env.jump(car.table, p).expect("jump");
    }
    // the ending transaction: the places, the reveal of 100 Brakes, the commit
    end_by_signal(&mut env, &car);
    println!("impact signal, 100 Brakes, 99 Jumps: {} CU", env.last_cu);
    assert!(env.last_cu < 200_000);
    let t = env.table(car.table);
    assert_eq!(
        t.seats[..100]
            .iter()
            .filter(|s| s.brake_ms().is_some())
            .count(),
        100
    );
    // the reveal of the worst case: 100 seats, 99 Jumps, 100 Brakes, inside the CPI data limit
    env.reveal(&car).expect("reveal");
    let (event, bytes) = env.revealed();
    println!(
        "reveal_ride, 100 Brakes, 99 Jumps: {} CU, event {bytes} B",
        env.last_cu
    );
    assert_eq!((event.seats.len(), event.brakes.len()), (100, 100));
    assert_eq!(event.seats.iter().filter(|s| s.order != 0).count(), 99);
    assert!(bytes <= 10_240);
    assert!(env.last_cu < 140_000);
    let remaining = env.finalize_remaining(&car);
    let finalize = env.finalize_ix(&car, remaining);
    let payer = env.admin.insecure_clone();
    env.on_base(car.table, |e| {
        e.send_v0(&[cu_limit(1_400_000), finalize], &payer)
    })
    .expect("finalize");
    println!("finalize after 100 Brakes revealed: {} CU", env.last_cu);
    // ticket 19 case B, the worst: 99 Jumps (96 early, 3 places) after 100 Brakes
    assert!(
        env.last_cu < FINALIZE_CU_BUDGET,
        "finalize, 100 seats, 99 Jumps, 100 Brakes: {} CU",
        env.last_cu
    );
}

#[test]
fn a_void_ride_after_brakes_reveals_them_and_refunds_in_full_with_no_txp() {
    let draw = draw_where(|r| r.crash_ms >= 60_000);
    let (mut env, car, riders) = braking(draw);
    for (who, secs) in [(ANA, 10.0), (CY, 12.0)] {
        env.at_ride(car.table, secs);
        env.brake(car.table, &riders[who]).expect("brake");
    }
    env.at_ride(car.table, 20.0);
    env.jump(car.table, &riders[BEN]).expect("jump");
    // the validator stops for 8 s: only ticks arrive after it, and the first one voids the ride
    let (slot, now) = (env.slot, env.now);
    env.set_clock(slot + 10, now + 8);
    env.tick(car.table, &riders[DEE], false)
        .expect("the tick lands and voids the ride");
    let t = env.table(car.table);
    assert_eq!(
        (t.phase, t.outcome, t.reason),
        (PHASE_OVER, OUTCOME_REFUND, railcar::state::REASON_OUTAGE)
    );
    // the void ride is revealed like any other: the draw and every Brake
    let base = env.on_base(car.table, |e| {
        let d = e.svm.get_account(&s(car.table)).expect("base").data;
        *bytemuck::from_bytes::<Table>(&d[8..Table::SPACE])
    });
    assert_eq!((base.revealed, base.reveal_draw), (1, draw));
    let brake_of = |p: &Person| base.seats[usize::from(env.seat_of(car.table, p))].brake_ms();
    assert_eq!(
        riders.iter().map(brake_of).collect::<Vec<_>>(),
        vec![Some(10_000), None, Some(12_000), None, None]
    );
    env.all_events.clear();
    env.settle(&car);
    assert_refunded(&env, &riders);
    let settled = env.all_events_of::<ManySeatSettled>();
    assert_eq!(settled.len(), 1);
    assert_eq!(
        (settled[0].kind, settled[0].places.len()),
        (tesoro_core::ledger::lifecycle::RunKind::ByGame.code(), 0),
        "a refund names no place, so no TXP"
    );
}

// =========================================================================================
// Outage, abandoned rides and the paths around the draw and the commit (ticket 08)
// =========================================================================================

impl Env {
    fn request_draw(&mut self, table: APk) -> Result<(), Failed> {
        let i = ix(
            railcar::ID,
            railcar::accounts::RequestDraw {
                payer: a(self.oracle.pubkey()),
                table,
                vault: vault_addr(table),
                oracle_queue: sdk_key(ephemeral_rollups_sdk::vrf::consts::DEFAULT_EPHEMERAL_QUEUE),
                program_identity: rpda(&[ephemeral_rollups_sdk::vrf::consts::IDENTITY]),
                vrf_program: sdk_key(ephemeral_rollups_sdk::vrf::consts::VRF_PROGRAM_ID),
                slot_hashes: a(solana_sdk::sysvar::slot_hashes::ID),
                system_program: anchor_lang::system_program::ID,
            },
            railcar::instruction::RequestDraw {},
            vec![],
        );
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])
    }

    /// `commit_table` from a stranger; a commit that lands is stood in (base holds the Table).
    fn commit_table(&mut self, table: APk) -> Result<(), Failed> {
        let (fee, context, magic) = self.magic_accounts();
        let i = ix(
            railcar::ID,
            railcar::accounts::CommitTable {
                caller: a(self.oracle.pubkey()),
                table,
                sponsor: sponsor_addr(),
                magic_fee_vault: fee,
                magic_context: context,
                magic_program: magic,
            },
            railcar::instruction::CommitTable {},
            vec![],
        );
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])?;
        self.commit_standin(table);
        Ok(())
    }

    fn close_car(&mut self, car: &Car) -> Result<(), Failed> {
        let c: railcar::state::Car = self.load(car.key);
        let i = ix(
            railcar::ID,
            railcar::accounts::CloseCar {
                caller: a(self.oracle.pubkey()),
                car: car.key,
                car_payer: c.payer,
                receipt: receipt(car.tesoro),
                match_state: car.tesoro,
            },
            railcar::instruction::CloseCar {},
            vec![],
        );
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])
    }

    /// Core's `close_receipt`: the receipt's rent back to its payer, 14 days after settlement.
    fn close_receipt(&mut self, car: &Car) -> Result<(), Failed> {
        let r: SettlementReceipt = self.load(receipt(car.tesoro));
        let i = ix(
            tesoro_core::ID,
            tesoro_core::accounts::CloseReceipt {
                caller: a(self.oracle.pubkey()),
                receipt: receipt(car.tesoro),
                payer: r.payer,
            },
            tesoro_core::instruction::CloseReceipt {},
            vec![],
        );
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])
    }

    /// `skip_car`: the Table passes over a car core refunded or closed before it rode.
    fn skip_car(&mut self, car: &Car) -> Result<(), Failed> {
        let i = ix(
            railcar::ID,
            railcar::accounts::SkipCar {
                caller: a(self.oracle.pubkey()),
                table: car.table,
                config: config_addr(),
                car: car.key,
                match_state: car.tesoro,
                receipt: receipt(car.tesoro),
            },
            railcar::instruction::SkipCar {},
            vec![],
        );
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])
    }

    /// Core's `close_many_seat_match`: a finished car's account goes, its rent to its payer.
    fn close_core_car(&mut self, car: &Car) -> Result<(), Failed> {
        let payer = APk::new_from_array(self.core_car(car).payer);
        let i = ix(
            tesoro_core::ID,
            tesoro_core::accounts::CloseManySeatMatch {
                caller: a(self.oracle.pubkey()),
                match_state: car.tesoro,
                payer,
            },
            tesoro_core::instruction::CloseManySeatMatch {},
            vec![],
        );
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])
    }

    /// Core's anyone-refund of a car that left and was never settled.
    fn refund_car(&mut self, car: &Car) -> Result<(), Failed> {
        let i = ix(
            tesoro_core::ID,
            tesoro_core::accounts::RefundManySeatMatch {
                caller: a(self.oracle.pubkey()),
                payer: a(self.oracle.pubkey()),
                game_record: game_record(),
                game_program: railcar::ID,
                program_data: program_data(),
                match_state: car.tesoro,
                receipt: receipt(car.tesoro),
                system_program: anchor_lang::system_program::ID,
                event_authority: tpda(&[b"__event_authority"]),
                program: tesoro_core::ID,
            },
            tesoro_core::instruction::RefundManySeatMatch {},
            vec![],
        );
        let payer = self.oracle.insecure_clone();
        self.send(&[i], &payer, &[])
    }

    fn create_fuel(&mut self, n: u8, lamports: u64) -> APk {
        let op = self.operator.insecure_clone();
        let fuel = rpda(&[railcar::state::FUEL_SEED, &[n]]);
        let i = ix(
            railcar::ID,
            railcar::accounts::CreateFuel {
                operator: a(op.pubkey()),
                config: config_addr(),
                fuel,
                system_program: anchor_lang::system_program::ID,
            },
            railcar::instruction::CreateFuel { n, lamports },
            vec![],
        );
        self.send(&[i], &op, &[]).expect("create fuel");
        fuel
    }

    fn refill(&mut self, signer: &Keypair, fuel: APk, amount: u64) -> Result<(), Failed> {
        let i = ix(
            railcar::ID,
            railcar::accounts::RefillSponsor {
                operator: a(signer.pubkey()),
                config: config_addr(),
                fuel,
                sponsor: sponsor_addr(),
            },
            railcar::instruction::RefillSponsor { amount },
            vec![],
        );
        let kp = signer.insecure_clone();
        self.send(&[i], &kp, &[])
    }

    fn lamports(&self, k: APk) -> u64 {
        self.svm.get_account(&s(k)).map_or(0, |acc| acc.lamports)
    }

    /// Leaves the Sponsor with its rent and nothing to pay a commit with.
    fn drain_sponsor(&mut self) {
        let mut acct = self.svm.get_account(&s(sponsor_addr())).expect("sponsor");
        acct.lamports = self.svm.minimum_balance_for_rent_exemption(acct.data.len());
        self.svm
            .set_account(s(sponsor_addr()), acct)
            .expect("drain");
    }

    /// Every event of type `E` the transactions since `all_events` was cleared emitted by CPI.
    fn all_events_of<E: AnchorDeserialize + Discriminator>(&self) -> Vec<E> {
        self.all_events
            .iter()
            .filter(|d| d.len() > 16 && d[8..16] == *E::DISCRIMINATOR)
            .map(|d| E::deserialize(&mut &d[16..]).expect("event"))
            .collect()
    }

    /// With `TESORO_RAILCAR_FIXTURE=<dir>` set, writes the riders and the event CPIs of the last
    /// transaction (a `finalize`) to `<dir>/<name>.json` for the keeper's Points tests. Railcar's
    /// own `RideRevealed` is left out: the file stands for core's events.
    fn write_events_fixture(&self, name: &str, riders: &[Person]) {
        let Ok(dir) = std::env::var("TESORO_RAILCAR_FIXTURE") else {
            return;
        };
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        let ours = railcar::RideRevealed::DISCRIMINATOR;
        let events: Vec<String> = self
            .last_events
            .iter()
            .filter(|e| e.len() < 16 || &e[8..16] != ours)
            .map(|e| format!("\"{}\"", hex(e)))
            .collect();
        let who: Vec<String> = riders
            .iter()
            .map(|p| format!("\"{}\"", p.account))
            .collect();
        std::fs::create_dir_all(&dir).expect("fixture dir");
        std::fs::write(
            format!("{dir}/{name}.json"),
            format!(
                "{{\"riders\":[{}],\"events\":[{}]}}\n",
                who.join(","),
                events.join(",")
            ),
        )
        .expect("fixture");
    }
}

#[test]
fn an_outage_voids_the_ride_and_refunds_every_entry_with_no_txp() {
    let draw = draw_where(|r| r.crash_ms >= 60_000);
    let (mut env, car, riders) = riding(draw);
    env.at_ride(car.table, 25.0);
    env.jump(car.table, &riders[ANA]).expect("jump");
    // the validator stops for 8 s: Ben's Jump is the first transaction after, 10 slots later
    let (slot, now) = (env.slot, env.now);
    env.set_clock(slot + 10, now + 8);
    env.jump(car.table, &riders[BEN])
        .expect("the Jump lands and voids the ride");
    let t = env.table(car.table);
    assert_eq!(
        (t.phase, t.outcome, t.reason, t.jumps, t.dirty),
        (
            PHASE_OVER,
            OUTCOME_REFUND,
            railcar::state::REASON_OUTAGE,
            1,
            0
        )
    );
    let ben = env.seat_of(car.table, &riders[BEN]);
    assert!(
        t.seats[usize::from(ben)].aboard(),
        "Ben's Jump is not recorded"
    );
    env.settle(&car);
    assert_refunded(&env, &riders);
    env.write_events_fixture("outage", &riders);
}

#[test]
fn an_outage_is_judged_before_the_impact() {
    let draw = draw_where(|r| (30_000..60_000).contains(&r.crash_ms));
    let (mut env, car, riders) = riding(draw);
    env.at_ride(car.table, 12.0);
    env.jump(car.table, &riders[ANA]).expect("jump");
    // the rollup crawls at 40 slots a second until past the Impact: the first signal there
    // finds the slow stretch, not the wall
    let (slot, now) = (env.slot, env.now);
    let impact = env.impact_slot(car.table);
    let secs = ((impact - slot) / 40 + 1) as i64;
    env.set_clock(impact + 1, now + secs);
    env.signal(car.table).expect("signal");
    let t = env.table(car.table);
    assert_eq!(
        (t.outcome, t.reason),
        (OUTCOME_REFUND, railcar::state::REASON_OUTAGE)
    );
}

#[test]
fn a_rollup_with_jitter_rides_to_the_impact_as_usual() {
    let draw = draw_where(|r| (30_000..40_000).contains(&r.crash_ms));
    let (mut env, car, riders) = riding(draw);
    let (slot0, ts0) = (env.slot, env.now);
    // 70 slots a second on average, in uneven steps, the clock in whole seconds; a signal every
    // 0.3 s from one page, Ana Jumps 20 s in
    let (mut real, mut k, mut jumped) = (0.0f64, 0u64, false);
    while env.table(car.table).phase == PHASE_RIDING {
        k += 1;
        real += 0.3;
        let wobble = [0.0, 0.25, -0.2, 0.1][(k % 4) as usize];
        let slot = slot0 + ((real + wobble * 0.3) * 70.0) as u64;
        env.set_clock(slot.max(env.slot), ts0 + real.floor() as i64);
        if real >= 20.0 && !jumped {
            jumped = true;
            env.jump(car.table, &riders[ANA]).expect("jump");
        } else {
            env.signal(car.table).expect("signal");
        }
        assert!(k < 1_000, "the ride never ended");
    }
    let t = env.table(car.table);
    assert_eq!(
        (t.outcome, t.reason, t.jumps),
        (OUTCOME_PLACED, railcar::state::REASON_PLAYED, 1)
    );
}

#[test]
fn a_ride_every_page_left_ends_at_its_impact_from_anyones_late_signal() {
    let draw = draw_where(|r| (30_000..60_000).contains(&r.crash_ms));
    let (mut env, car, riders) = riding(draw);
    env.at_ride(car.table, 12.0);
    env.jump(car.table, &riders[ANA]).expect("jump");
    // every page closed; the keeper's safety sweep signals 15 minutes later (healthy rollup)
    env.set_time(env.now + 15 * 60);
    env.signal(car.table).expect("the sweep's signal");
    let t = env.table(car.table);
    assert_eq!(
        (t.phase, t.outcome, t.reason),
        (PHASE_OVER, OUTCOME_PLACED, railcar::state::REASON_PLAYED)
    );
    assert_eq!(
        t.over_ms(),
        env.vault(car.table).crash_ms,
        "ends where the wall was"
    );
    env.finalize(&car).expect("finalize");
    env.write_events_fixture("one-jumper", &riders);
    // Ana, the one Jumper, takes the whole 250 TXP (as in one_jumper)
    assert_eq!(txps(&env, &riders), vec![250, 0, 0, 0, 0]);
    assert_burned(&env, &riders);
}

#[test]
fn a_missing_draw_is_asked_again_every_twenty_seconds_and_at_most_three_times() {
    let mut env = Env::new(2);
    let (car, _riders) = boarded(&mut env, 5);
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    env.start_ride(&car).expect("start");
    let table = car.table;
    let started = env.table(table).started_slot();
    let retry = railcar::state::DRAW_RETRY_SLOTS;
    let not_due = rcode(railcar::RailcarError::DrawNotDue);
    env.set_slot(started + retry - 1);
    assert_eq!(code(&env.request_draw(table).unwrap_err()), not_due);
    env.set_slot(started + retry);
    env.request_draw(table).expect("second request");
    let t = env.table(table);
    assert_eq!((t.req_count, t.req_nonce(), t.req_pending), (2, 1, 1));
    // the answer to the first request is no longer accepted
    let stale = env.callback_for(table, 0, [7; 32]).unwrap_err();
    assert_eq!(code(&stale), rcode(railcar::RailcarError::StaleRequest));
    env.set_slot(started + 2 * retry);
    env.request_draw(table).expect("third request");
    env.set_slot(started + 3 * retry);
    assert_eq!(
        code(&env.request_draw(table).unwrap_err()),
        not_due,
        "three in all"
    );
    env.callback(table, [7; 32]).expect("the third answer");
    assert_eq!(env.table(table).phase, PHASE_RIDING);
    env.set_slot(started + 4 * retry);
    assert_eq!(
        code(&env.request_draw(table).unwrap_err()),
        not_due,
        "never once the draw is in"
    );
}

#[test]
fn a_draw_request_past_the_window_is_refused() {
    let mut env = Env::new(2);
    let (car, _riders) = boarded(&mut env, 5);
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    env.start_ride(&car).expect("start");
    let started = env.table(car.table).started_slot();
    env.set_slot(started + railcar::state::DRAW_WINDOW_SLOTS + 1);
    let err = env.request_draw(car.table).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::DrawNotDue));
}

#[test]
fn a_commit_is_repeated_only_after_its_doubling_wait_while_the_result_is_young() {
    let draw = draw_where(|r| r.crash_ms >= 30_000);
    let (mut env, car, _riders) = riding(draw);
    end_by_signal(&mut env, &car);
    let table = car.table;
    let not_due = rcode(railcar::RailcarError::CommitNotDue);
    let over_at = env.table(table).over_at();
    assert_eq!(env.table(table).commit_tries, 1);
    assert_eq!(code(&env.commit_table(table).unwrap_err()), not_due);
    let retry = table_kit::COMMIT_RETRY_SECS;
    env.set_time(over_at + retry);
    env.commit_table(table).expect("first repeat");
    assert_eq!(env.table(table).commit_tries, 2);
    env.set_time(over_at + 2 * retry);
    assert_eq!(
        code(&env.commit_table(table).unwrap_err()),
        not_due,
        "the wait doubled"
    );
    env.set_time(over_at + 3 * retry);
    env.commit_table(table).expect("second repeat");
    env.set_time(over_at + table_kit::COMMIT_WINDOW_SECS);
    assert_eq!(
        code(&env.commit_table(table).unwrap_err()),
        not_due,
        "an old result is not committed again"
    );
}

#[test]
fn a_ride_that_ends_with_a_dry_sponsor_is_committed_after_a_refill() {
    let draw = draw_where(|r| r.crash_ms >= 30_000);
    let (mut env, car, _riders) = riding(draw);
    env.drain_sponsor();
    let impact = env.impact_slot(car.table);
    env.set_slot(impact);
    env.signal(car.table)
        .expect("the ride ends even with no Sponsor money");
    let t = env.table(car.table);
    assert_eq!((t.phase, t.dirty), (PHASE_OVER, 1), "owed its first commit");
    let dry = env.commit_table(car.table).unwrap_err();
    assert_eq!(code(&dry), rcode(railcar::RailcarError::SponsorDry));
    let fuel = env.create_fuel(0, 2 * SOL);
    let op = env.operator.insecure_clone();
    env.refill(&op, fuel, SOL).expect("refill");
    env.commit_table(car.table).expect("the owed commit");
    assert_eq!(env.table(car.table).dirty, 0);
    env.finalize(&car).expect("base has the result");
}

#[test]
fn only_the_operator_refills_the_sponsor_and_the_fuel_keeps_its_rent() {
    let mut env = Env::new(2);
    let fuel = env.create_fuel(3, SOL);
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), SOL).expect("airdrop");
    let err = env.refill(&stranger, fuel, 1_000).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::NotOperator));
    let op = env.operator.insecure_clone();
    let (fuel_before, sponsor_before) = (env.lamports(fuel), env.lamports(sponsor_addr()));
    let err = env.refill(&op, fuel, fuel_before).unwrap_err();
    assert_eq!(
        code(&err),
        rcode(railcar::RailcarError::Overflow),
        "keeps rent"
    );
    env.refill(&op, fuel, SOL / 2).expect("refill");
    assert_eq!(env.lamports(fuel), fuel_before - SOL / 2);
    assert_eq!(env.lamports(sponsor_addr()), sponsor_before + SOL / 2);
}

#[test]
fn a_car_closes_only_once_core_froze_it_and_its_rent_goes_back() {
    let mut env = Env::new(2);
    let (car, riders) = boarded(&mut env, 5);
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    let c: railcar::state::Car = env.load(car.key);
    let err = env.close_car(&car).unwrap_err();
    assert_eq!(code(&err), rcode(railcar::RailcarError::NotFrozen));
    // nobody ever started the ride: 24 h after departure anyone refunds it through core
    env.set_time(env.now + tesoro_core::ledger::many_seat::REFUND_AFTER_SECS);
    env.refund_car(&car).expect("core refund");
    let payer_before = env.lamports(c.payer);
    let rent = env.lamports(car.key);
    env.close_car(&car).expect("close car");
    assert_eq!(env.lamports(car.key), 0);
    assert_eq!(env.lamports(c.payer), payer_before + rent);
    assert_eq!(env.stage(&car), ManyStage::Refunding);
    env.pay_pages(&car);
    assert_refunded(&env, &riders);
}

#[test]
fn lamports_on_a_closed_match_address_block_neither_the_table_nor_the_cars_rent() {
    let mut env = Env::new(2);
    let (car, _) = boarded(&mut env, 5);
    env.set_time(env.now + COUNTDOWN_SECS);
    env.check(&car).expect("depart");
    // never ridden: core refunds it, and in time its receipt and its account are gone
    env.set_time(env.now + DAY);
    env.refund_car(&car).expect("core refund");
    env.pay_pages(&car);
    env.set_time(env.now + 14 * DAY + 1);
    env.close_receipt(&car).expect("receipt closed");
    env.close_core_car(&car).expect("core car closed");
    env.svm.airdrop(&s(car.tesoro), 890_880).expect("dust");
    let next = env.table(car.table).next_car();
    env.skip_car(&car).expect("the Table passes the car over");
    assert!(env.table(car.table).next_car() > next);
    env.close_car(&car).expect("the car's rent goes back");
    assert_eq!(env.lamports(car.key), 0);
}

/// A relayer-paid open: the opener's wallet is a `Signer` of Railcar's `open_car`, so the relayer
/// pays and the wallet signs: the car opens; with no wallet signature it is refused.
#[test]
fn a_relayer_paid_open_carries_the_openers_wallet_signature_and_refuses_without_it() {
    const ACCOUNT_NOT_SIGNER: u32 = 3010;
    let mut env = Env::new(2);
    let ana = env.rider();
    let relayer = Keypair::new();
    env.svm
        .airdrop(&relayer.pubkey(), 100 * SOL)
        .expect("airdrop");
    let mut open = env.open_car_ix(&ana);
    open.accounts[0].pubkey = relayer.pubkey();
    // without the wallet's signature
    open.accounts[1].is_signer = false;
    let err = env.send(&[open.clone()], &relayer, &[]).unwrap_err();
    assert_eq!(code(&err), ACCOUNT_NOT_SIGNER);
    // with it
    open.accounts[1].is_signer = true;
    let kp = ana.kp.insecure_clone();
    env.send(&[open], &relayer, &[&kp])
        .expect("the wallet's signature reaches core");
    assert_eq!(env.config().next_car, 1);
}
