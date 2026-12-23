//! LiteSVM harness for the paid-entry core: a Config with real SPL mints and token accounts, a
//! forged Game program, Players with USDC, and helpers that read balances back.
#![allow(dead_code, clippy::result_large_err)]

use anchor_lang::prelude::Pubkey as APk;
use anchor_lang::solana_program::program_option::COption;
use anchor_lang::solana_program::program_pack::Pack;
use anchor_lang::{
    AccountDeserialize, AnchorDeserialize, Discriminator, InstructionData, ToAccountMetas,
};
use anchor_spl::token::{spl_token, ID as TOKEN_PROGRAM_ID};
use litesvm::types::FailedTransactionMetadata;
use litesvm::LiteSVM;
use solana_sdk::account::Account;
use solana_sdk::clock::Clock;
use solana_sdk::instruction::{AccountMeta, Instruction, InstructionError};
use solana_sdk::pubkey::Pubkey as Pk;
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use solana_sdk::transaction::{Transaction, TransactionError};
use tesoro_core::ledger::{CoreError, PrizeRulesData, Settings, GEMA, USDO};
use tesoro_core::state::*;
use tesoro_core::{accounts, instruction, MatchResult};

pub mod draw;
pub mod many_seat;

pub const SOL: u64 = 1_000_000_000;
/// The clock at setup; Tournament 1 starts here.
pub const T0: i64 = 1_800_000_000;
pub const DAY: i64 = 24 * 60 * 60;
pub const HOUR: i64 = 60 * 60;
/// The test Game program and the slot it was deployed in.
pub const GAME: APk = APk::new_from_array([9; 32]);
pub const GAME_SLOT: u64 = 100;
pub const LISTED_FOR_EVER: i64 = 4_000_000_000;
pub const ONE: u64 = GEMA;
pub const FIVE: u64 = 5 * GEMA;
pub const TEN: u64 = 10 * GEMA;
/// Every Player starts with this much USDC.
pub const START_USDC: u64 = 1_000 * USDO;

pub fn a(p: Pk) -> APk {
    APk::new_from_array(p.to_bytes())
}
pub fn s(p: APk) -> Pk {
    Pk::new_from_array(p.to_bytes())
}
pub fn pda(seeds: &[&[u8]]) -> APk {
    APk::find_program_address(seeds, &tesoro_core::ID).0
}

/// The settings the harness runs with: the spec's starting fees and prize rules, one-day
/// Tournaments so a Match can straddle two.
pub fn settings() -> Settings {
    Settings {
        purchase_fee_bps: 1_500,
        cashout_fee_bps: 500,
        prize_rules: PrizeRulesData {
            grand_bps: 2_500,
            big_count: 10,
            big_bps: 250,
            small_bps: 5_000,
            small_prize: 100 * USDO,
            max_small: 4_096,
        },
        max_payout_per_txp: 19_000,
        tournament_secs: DAY,
        seal_grace_secs: HOUR,
        review_secs: DAY,
        claim_secs: 30 * DAY,
    }
}

pub fn ix(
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
        program_id: s(tesoro_core::ID),
        accounts: metas,
        data: data.data(),
    }
}

pub fn w(k: APk) -> AccountMeta {
    AccountMeta::new(s(k), false)
}
pub fn r(k: APk) -> AccountMeta {
    AccountMeta::new_readonly(s(k), false)
}

/// The custom error code a failed transaction returned.
pub fn code(err: FailedTransactionMetadata) -> u32 {
    match &err.err {
        TransactionError::InstructionError(_, InstructionError::Custom(c)) => *c,
        other => panic!("unexpected error {other:?}\n{:#?}", err.meta.logs),
    }
}
pub fn te(e: tesoro_core::error::TesoroError) -> u32 {
    anchor_lang::error::ERROR_CODE_OFFSET + e as u32
}
pub fn ce(e: CoreError) -> u32 {
    tesoro_core::error::CORE_ERROR_OFFSET + e.code()
}
pub fn anchor(e: anchor_lang::error::ErrorCode) -> u32 {
    e.into()
}

// ---- forged upgradeable Game programs ----

pub const UPGRADEABLE_LOADER: &str = "BPFLoaderUpgradeab1e11111111111111111111111";

pub fn program_data_address(program: Pk) -> Pk {
    let loader: Pk = UPGRADEABLE_LOADER.parse().expect("loader id");
    Pk::find_program_address(&[program.as_ref()], &loader).0
}

/// Writes an upgradeable-loader Program account and its ProgramData, as the loader lays them out.
pub fn forge_upgradeable_program(svm: &mut LiteSVM, program: Pk, authority: Option<Pk>, slot: u64) {
    let loader: Pk = UPGRADEABLE_LOADER.parse().expect("loader id");
    let pd = program_data_address(program);
    let mut prog = 2u32.to_le_bytes().to_vec();
    prog.extend_from_slice(pd.as_ref());
    svm.set_account(
        program,
        Account {
            lamports: SOL,
            data: prog,
            owner: loader,
            executable: true,
            rent_epoch: 0,
        },
    )
    .expect("program");
    set_program_data(svm, program, authority, slot);
}

/// Rewrites the ProgramData of a forged program (an upgrade when the slot moves).
pub fn set_program_data(svm: &mut LiteSVM, program: Pk, authority: Option<Pk>, slot: u64) {
    let loader: Pk = UPGRADEABLE_LOADER.parse().expect("loader id");
    let mut data = 3u32.to_le_bytes().to_vec();
    data.extend_from_slice(&slot.to_le_bytes());
    match authority {
        Some(k) => {
            data.push(1);
            data.extend_from_slice(k.as_ref());
        }
        None => {
            data.push(0);
            data.extend_from_slice(&[0; 32]);
        }
    }
    data.extend_from_slice(&[0xAB; 64]);
    svm.set_account(
        program_data_address(program),
        Account {
            lamports: 10 * SOL,
            data,
            owner: loader,
            executable: false,
            rent_epoch: 0,
        },
    )
    .expect("program data");
}

/// Names `authority` as the upgrade authority of a program LiteSVM loaded from a file.
pub fn set_upgrade_authority(svm: &mut LiteSVM, program: Pk, authority: Pk) {
    let pd = program_data_address(program);
    let mut acct = svm.get_account(&pd).expect("program data");
    acct.data[12] = 1;
    acct.data[13..45].copy_from_slice(authority.as_ref());
    svm.set_account(pd, acct).expect("set program data");
}

/// Redeploys a forged program at `slot` with `code` as its executable bytes (a real upgrade when
/// the bytes differ), followed by `zeros` zero bytes.
pub fn set_program_code(
    svm: &mut LiteSVM,
    program: Pk,
    authority: Option<Pk>,
    slot: u64,
    code: &[u8],
    zeros: usize,
) {
    set_program_data(svm, program, authority, slot);
    let pd = program_data_address(program);
    let mut acct = svm.get_account(&pd).expect("program data");
    acct.data.truncate(45);
    acct.data.extend_from_slice(code);
    acct.data.resize(45 + code.len() + zeros, 0);
    acct.lamports = 1_000 * SOL;
    svm.set_account(pd, acct).expect("set program data");
}

/// What the loader's `ExtendProgram` does to a ProgramData: the deploy slot becomes `slot` and
/// `zeros` zero bytes are appended. The executable bytes, and the upgrade authority, stay.
pub fn extend_program(svm: &mut LiteSVM, program: Pk, slot: u64, zeros: usize) {
    let pd = program_data_address(program);
    let mut acct = svm.get_account(&pd).expect("program data");
    acct.data[4..12].copy_from_slice(&slot.to_le_bytes());
    let len = acct.data.len() + zeros;
    acct.data.resize(len, 0);
    acct.lamports = 1_000 * SOL;
    svm.set_account(pd, acct).expect("set program data");
}

/// `SetComputeUnitLimit` of the compute budget program.
pub fn compute_units(units: u32) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(&units.to_le_bytes());
    Instruction {
        program_id: "ComputeBudget111111111111111111111111111111"
            .parse()
            .expect("compute budget id"),
        accounts: vec![],
        data,
    }
}

/// The most compute one transaction may ask for.
pub const MAX_UNITS: u32 = 1_400_000;

/// The admin's off-chain hash: SHA-256 of the executable bytes without trailing zeros.
pub fn code_hash(svm: &LiteSVM, program: Pk) -> [u8; 32] {
    let acct = svm
        .get_account(&program_data_address(program))
        .expect("program data");
    let code = &acct.data[45..];
    let end = code.iter().rposition(|b| *b != 0).map_or(0, |i| i + 1);
    solana_sdk::hash::hash(&code[..end]).to_bytes()
}

// ---- SPL accounts written directly ----

pub fn put_mint(svm: &mut LiteSVM, key: APk, authority: APk, supply: u64) {
    let mut data = vec![0u8; spl_token::state::Mint::LEN];
    spl_token::state::Mint {
        mint_authority: COption::Some(authority),
        supply,
        decimals: 6,
        is_initialized: true,
        freeze_authority: COption::None,
    }
    .pack_into_slice(&mut data);
    svm.set_account(
        s(key),
        Account {
            lamports: 10_000_000,
            data,
            owner: s(TOKEN_PROGRAM_ID),
            executable: false,
            rent_epoch: 0,
        },
    )
    .expect("mint");
}

pub fn put_token(svm: &mut LiteSVM, key: APk, mint: APk, owner: APk, amount: u64) {
    let mut data = vec![0u8; spl_token::state::Account::LEN];
    spl_token::state::Account {
        mint,
        owner,
        amount,
        delegate: COption::None,
        state: spl_token::state::AccountState::Initialized,
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: COption::None,
    }
    .pack_into_slice(&mut data);
    svm.set_account(
        s(key),
        Account {
            lamports: 10_000_000,
            data,
            owner: s(TOKEN_PROGRAM_ID),
            executable: false,
            rent_epoch: 0,
        },
    )
    .expect("token account");
}

/// An SPL Token `Transfer` (tag 3).
pub fn spl_transfer(from: APk, to: APk, owner: APk, amount: u64) -> Instruction {
    let mut data = vec![3];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: s(TOKEN_PROGRAM_ID),
        accounts: vec![w(from), w(to), AccountMeta::new_readonly(s(owner), true)],
        data,
    }
}

/// An SPL Token `Burn` (tag 8).
pub fn spl_burn(from: APk, mint: APk, owner: APk, amount: u64) -> Instruction {
    let mut data = vec![8];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: s(TOKEN_PROGRAM_ID),
        accounts: vec![w(from), w(mint), AccountMeta::new_readonly(s(owner), true)],
        data,
    }
}

// ---- the environment ----

pub struct Person {
    pub kp: Keypair,
    pub key: APk,
    pub account: APk,
    pub usdc: APk,
    pub usdo: APk,
}

impl Person {
    pub fn protections(&self) -> APk {
        protections_pda(&self.account)
    }
}

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    /// The Game's settle authority (signs settles and Game refunds directly in these tests).
    pub game_auth: Keypair,
    /// The Game program's upgrade authority.
    pub game_ctl: Keypair,
    pub usdc_mint: APk,
    pub fee_owner: Keypair,
    pub fee_account: APk,
    /// The ID-check key: co-signs big-prize claims.
    pub kyc: Keypair,
    pub last_cu: u64,
    pub last_size: usize,
    pub last_inner: Vec<Vec<u8>>,
    pub last_logs: Vec<String>,
    seed: u8,
}

pub fn config_pda() -> APk {
    pda(&[V2, CONFIG_SEED])
}
pub fn usdo_mint() -> APk {
    pda(&[V2, USDO_MINT_SEED])
}
pub fn reserve() -> APk {
    pda(&[V2, RESERVE_SEED])
}
pub fn rollover() -> APk {
    pda(&[V2, ROLLOVER_SEED])
}
pub fn game_record(game: APk) -> APk {
    pda(&[V2, GAME_SEED, game.as_ref()])
}
pub fn match_pda(opener: APk, n: u64) -> APk {
    pda(&[V2, MATCH_SEED, opener.as_ref(), &n.to_le_bytes()])
}
pub fn receipt_pda(m: APk) -> APk {
    pda(&[V2, RECEIPT_SEED, m.as_ref()])
}
pub fn pair_pda(opener: APk, joiner: APk) -> APk {
    pda(&[V2, PAIR_SEED, opener.as_ref(), joiner.as_ref()])
}
pub fn event_authority() -> APk {
    pda(&[b"__event_authority"])
}
pub fn record_pda(n: u64, account: APk) -> APk {
    txp_record_pda(n, &account).0
}
pub fn shard_of(n: u64, account: APk) -> APk {
    shard_pda(n, tesoro_core::ledger::shard_of(&account.to_bytes())).0
}

impl Env {
    /// Config initialised, the test Game registered and listed, Tournament 1 open at `T0`.
    pub fn new() -> Self {
        let mut env = Self::bare();
        env.init_config(settings()).expect("initialize_config");
        env.register_game();
        env.list_game(LISTED_FOR_EVER);
        env.open_tournament(1).expect("open Tournament 1");
        env
    }

    /// The program loaded, keys funded, the USDC mint and fee account written; no Config.
    pub fn bare() -> Self {
        let mut svm = LiteSVM::new();
        litesvm_magic_stub::install_at(&mut svm, s(draw::vrf_program()));
        draw::install_orao(&mut svm);
        let so = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../target/deploy/tesoro_core.so"
        );
        assert!(
            std::path::Path::new(so).exists(),
            "build the program first: pnpm build:programs"
        );
        svm.add_program_from_file(s(tesoro_core::ID), so)
            .expect("load program");
        let (admin, game_auth, game_ctl, fee_owner, kyc) = (
            Keypair::new(),
            Keypair::new(),
            Keypair::new(),
            Keypair::new(),
            Keypair::new(),
        );
        // The admin deployed core: only its upgrade authority creates the Config.
        set_upgrade_authority(&mut svm, s(tesoro_core::ID), admin.pubkey());
        for k in [&admin, &game_auth, &game_ctl, &fee_owner] {
            svm.airdrop(&k.pubkey(), 1_000 * SOL).expect("airdrop");
        }
        svm.set_sysvar(&Clock {
            unix_timestamp: T0,
            ..Clock::default()
        });
        let usdc_mint = a(Keypair::new().pubkey());
        put_mint(&mut svm, usdc_mint, a(admin.pubkey()), 0);
        let fee_account = a(Keypair::new().pubkey());
        put_token(&mut svm, fee_account, usdc_mint, a(fee_owner.pubkey()), 0);
        forge_upgradeable_program(&mut svm, s(GAME), Some(game_ctl.pubkey()), GAME_SLOT);
        Self {
            svm,
            admin,
            game_auth,
            game_ctl,
            usdc_mint,
            fee_owner,
            fee_account,
            kyc,
            last_cu: 0,
            last_size: 0,
            last_inner: Vec::new(),
            last_logs: Vec::new(),
            seed: 0,
        }
    }

    pub fn init_config(&mut self, settings: Settings) -> Result<(), FailedTransactionMetadata> {
        let admin = self.admin.insecure_clone();
        let program_data = a(program_data_address(s(tesoro_core::ID)));
        self.init_config_as(&admin, program_data, settings)
    }

    /// `initialize_config` signed by `admin`, naming `program_data` as core's ProgramData.
    pub fn init_config_as(
        &mut self,
        admin: &Keypair,
        program_data: APk,
        settings: Settings,
    ) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::InitializeConfig {
                admin: a(admin.pubkey()),
                program: tesoro_core::ID,
                program_data,
                config: config_pda(),
                authority: authority_pda(),
                usdc_mint: self.usdc_mint,
                usdo_mint: usdo_mint(),
                reserve: reserve(),
                rollover: rollover(),
                fee_account: self.fee_account,
                token_program: TOKEN_PROGRAM_ID,
                system_program: anchor_lang::system_program::ID,
            },
            instruction::InitializeConfig {
                settings,
                kyc_authority: a(self.kyc.pubkey()),
            },
            vec![],
        );
        self.send(&[i], admin, &[])
    }

    pub fn update_config(
        &mut self,
        settings: Settings,
        fee_account: APk,
    ) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::UpdateConfig {
                admin: a(self.admin.pubkey()),
                config: config_pda(),
                fee_account,
            },
            instruction::UpdateConfig {
                settings,
                kyc_authority: a(self.kyc.pubkey()),
            },
            vec![],
        );
        self.send_admin(&[i])
    }

    pub fn register_game(&mut self) {
        let ctl = self.game_ctl.insecure_clone();
        let i = ix(
            accounts::RegisterGame {
                payer: a(ctl.pubkey()),
                control: a(ctl.pubkey()),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                game_record: game_record(GAME),
                system_program: anchor_lang::system_program::ID,
            },
            instruction::RegisterGame {
                settle_authority: a(self.game_auth.pubkey()),
            },
            vec![],
        );
        self.send(&[i], &ctl, &[]).expect("register_game");
    }

    pub fn list_game(&mut self, until: i64) {
        let hash = code_hash(&self.svm, s(GAME));
        let i = ix(
            accounts::ListGame {
                admin: a(self.admin.pubkey()),
                config: config_pda(),
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
            },
            instruction::ListGame {
                listed_until: until,
                approved_hash: hash,
            },
            vec![],
        );
        self.send_admin(&[i]).expect("list_game");
    }

    /// The Game's build changes: other code is deployed at a later slot. Nothing on chain knows it
    /// until someone sends `refresh_listing`.
    pub fn upgrade_game(&mut self) {
        self.deploy_game(GAME_SLOT + 50, &[0xCD; 64], 0);
    }

    /// A stranger extends the Game program (the loader asks for no authority): the deploy slot
    /// moves to `slot`, `zeros` zero bytes are appended, and the code is the same.
    pub fn extend_game(&mut self, slot: u64, zeros: usize) {
        extend_program(&mut self.svm, s(GAME), slot, zeros);
    }

    /// The Game's upgrade authority deploys `code` at `slot`, followed by `zeros` zero bytes.
    pub fn deploy_game(&mut self, slot: u64, code: &[u8], zeros: usize) {
        let ctl = self.game_ctl.pubkey();
        set_program_code(&mut self.svm, s(GAME), Some(ctl), slot, code, zeros);
    }

    pub fn game(&self) -> GameRecord {
        self.load(game_record(GAME))
    }

    pub fn refresh_listing_ix(&self) -> Instruction {
        ix(
            accounts::RefreshListing {
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
            },
            instruction::RefreshListing {},
            vec![],
        )
    }

    /// `refresh_listing` sent by `by` (anyone), with the most compute a transaction may ask for.
    pub fn refresh_listing(&mut self, by: &Keypair) -> Result<(), FailedTransactionMetadata> {
        let i = self.refresh_listing_ix();
        self.send(&[compute_units(MAX_UNITS), i], by, &[])
    }

    pub fn list_game_ix(&self, until: i64, approved_hash: [u8; 32]) -> Instruction {
        ix(
            accounts::ListGame {
                admin: a(self.admin.pubkey()),
                config: config_pda(),
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
            },
            instruction::ListGame {
                listed_until: until,
                approved_hash,
            },
            vec![],
        )
    }

    /// `list_game` for `approved_hash`, with the most compute a transaction may ask for.
    pub fn list_game_as(
        &mut self,
        until: i64,
        approved_hash: [u8; 32],
    ) -> Result<(), FailedTransactionMetadata> {
        let i = self.list_game_ix(until, approved_hash);
        self.send_admin(&[compute_units(MAX_UNITS), i])
    }

    pub fn open_tournament_ix(&self, n: u64) -> Instruction {
        let payer = a(self.admin.pubkey());
        ix(
            accounts::OpenTournament {
                payer,
                config: config_pda(),
                previous: (n > 1).then(|| tournament_pda(n - 1)),
                tournament: tournament_pda(n),
                pool: pool_pda(n),
                usdo_mint: usdo_mint(),
                authority: authority_pda(),
                token_program: TOKEN_PROGRAM_ID,
                system_program: anchor_lang::system_program::ID,
            },
            instruction::OpenTournament { n },
            vec![],
        )
    }

    pub fn open_tournament(&mut self, n: u64) -> Result<(), FailedTransactionMetadata> {
        let i = self.open_tournament_ix(n);
        self.send_admin(&[i])
    }

    /// A Player with an Account, `START_USDC` USDC and an empty USDO account.
    pub fn person(&mut self) -> Person {
        self.person_of(Keypair::new())
    }

    /// [`Env::person`] for the wallet `kp`.
    pub fn person_of(&mut self, kp: Keypair) -> Person {
        self.seed += 1;
        self.svm.airdrop(&kp.pubkey(), 100 * SOL).expect("airdrop");
        let key = a(kp.pubkey());
        let account = account_pda(&key);
        let i = ix(
            accounts::CreateAccount {
                authority: key,
                account,
                invite_gate: pda(&[V2, INVITE_GATE_SEED]),
                payer: key,
                sponsor: None,
                system_program: anchor_lang::system_program::ID,
            },
            instruction::CreateAccount {},
            vec![],
        );
        self.send(&[i], &kp, &[]).expect("create_account");
        let usdc = a(Keypair::new().pubkey());
        put_token(&mut self.svm, usdc, self.usdc_mint, key, START_USDC);
        let usdo = a(Keypair::new().pubkey());
        put_token(&mut self.svm, usdo, usdo_mint(), key, 0);
        Person {
            kp,
            key,
            account,
            usdc,
            usdo,
        }
    }

    /// A Player with `gemas` Gemas bought with USDC.
    pub fn player_with(&mut self, gemas: u64) -> Person {
        let p = self.person();
        if gemas > 0 {
            self.buy(&p, gemas, PayWith::Usdc).expect("buy_gemas");
        }
        p
    }

    /// Gives a Player `amount` USDO as a prize would, keeping the Reserve backing it.
    pub fn grant_usdo(&mut self, p: &Person, amount: u64) {
        let supply = self.supply();
        put_mint(&mut self.svm, usdo_mint(), authority_pda(), supply + amount);
        let held = self.token(p.usdo);
        put_token(&mut self.svm, p.usdo, usdo_mint(), p.key, held + amount);
        let reserve_held = self.token(reserve());
        put_token(
            &mut self.svm,
            reserve(),
            self.usdc_mint,
            authority_pda(),
            reserve_held + amount,
        );
    }

    // ---- money ----

    pub fn buy_ix(
        &self,
        p: &Person,
        amount: u64,
        max_fee_bps: u16,
        pay_with: PayWith,
    ) -> Instruction {
        let n = self.config().latest_tournament;
        ix(
            accounts::BuyGemas {
                wallet: p.key,
                account: p.account,
                protections: p.protections(),
                config: config_pda(),
                tournament: tournament_pda(n),
                pool: pool_pda(n),
                source: match pay_with {
                    PayWith::Usdc => p.usdc,
                    PayWith::Usdo => p.usdo,
                },
                reserve: reserve(),
                fee_account: self.fee_account,
                usdo_mint: usdo_mint(),
                authority: authority_pda(),
                token_program: TOKEN_PROGRAM_ID,
            },
            instruction::BuyGemas {
                amount,
                max_fee_bps,
                pay_with,
            },
            vec![],
        )
    }

    pub fn buy(
        &mut self,
        p: &Person,
        amount: u64,
        pay_with: PayWith,
    ) -> Result<(), FailedTransactionMetadata> {
        let i = self.buy_ix(p, amount, 1_500, pay_with);
        self.send(&[i], &p.kp, &[])
    }

    pub fn cash_out_ix(&self, p: &Person, amount: u64, min_received: u64) -> Instruction {
        ix(
            accounts::CashOut {
                wallet: p.key,
                config: config_pda(),
                source: p.usdo,
                destination: p.usdc,
                reserve: reserve(),
                fee_account: self.fee_account,
                usdo_mint: usdo_mint(),
                authority: authority_pda(),
                token_program: TOKEN_PROGRAM_ID,
            },
            instruction::CashOut {
                amount,
                min_received,
            },
            vec![],
        )
    }

    pub fn cash_out(
        &mut self,
        p: &Person,
        amount: u64,
        min_received: u64,
    ) -> Result<(), FailedTransactionMetadata> {
        let i = self.cash_out_ix(p, amount, min_received);
        self.send(&[i], &p.kp, &[])
    }

    pub fn sweep_ix(&self, admin: APk) -> Instruction {
        ix(
            accounts::SweepSurplus {
                admin,
                config: config_pda(),
                reserve: reserve(),
                usdo_mint: usdo_mint(),
                fee_account: self.fee_account,
                authority: authority_pda(),
                token_program: TOKEN_PROGRAM_ID,
            },
            instruction::SweepSurplus {},
            vec![],
        )
    }

    pub fn set_break(&mut self, p: &Person, days: u16) {
        let i = ix(
            accounts::SetProtection {
                owner_authority: p.key,
                owner_account: p.account,
                protections: p.protections(),
                system_program: anchor_lang::system_program::ID,
            },
            instruction::SetBreak { days },
            vec![],
        );
        self.send(&[i], &p.kp, &[]).expect("set_break");
    }

    pub fn set_self_exclusion(&mut self, p: &Person, months: u16) {
        let i = ix(
            accounts::SetProtection {
                owner_authority: p.key,
                owner_account: p.account,
                protections: p.protections(),
                system_program: anchor_lang::system_program::ID,
            },
            instruction::SetSelfExclusion { months },
            vec![],
        );
        self.send(&[i], &p.kp, &[]).expect("set_self_exclusion");
    }

    pub fn set_entry_limit(&mut self, p: &Person, gemas: u64) {
        let i = ix(
            accounts::SetProtection {
                owner_authority: p.key,
                owner_account: p.account,
                protections: p.protections(),
                system_program: anchor_lang::system_program::ID,
            },
            instruction::SetEntryLimit { gemas },
            vec![],
        );
        self.send(&[i], &p.kp, &[]).expect("set_entry_limit");
    }

    // ---- Matches ----

    pub fn open_ix(&self, p: &Person, entry: u64, private: bool) -> (Instruction, APk) {
        self.open_for_ix(p, entry, private, None)
    }

    /// `open_match` naming `opponent` (an Account) as the only one who may join.
    pub fn open_for_ix(
        &self,
        p: &Person,
        entry: u64,
        private: bool,
        opponent: Option<APk>,
    ) -> (Instruction, APk) {
        let n = self.account(p).next_match;
        let m = match_pda(p.account, n);
        let i = ix(
            accounts::OpenMatch {
                payer: p.key,
                player_authority: p.key,
                seat_signer: p.key,
                config: config_pda(),
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                player_account: p.account,
                protections: p.protections(),
                match_state: m,
                system_program: anchor_lang::system_program::ID,
            },
            instruction::OpenMatch {
                game: GAME,
                entry,
                n,
                private,
                asset: 0,
                opponent,
            },
            vec![],
        );
        (i, m)
    }

    /// Opens a Challenge that only `opponent` may join.
    pub fn open_for(
        &mut self,
        p: &Person,
        entry: u64,
        opponent: APk,
    ) -> Result<APk, FailedTransactionMetadata> {
        let (i, m) = self.open_for_ix(p, entry, true, Some(opponent));
        self.send(&[i], &p.kp, &[]).map(|_| m)
    }

    pub fn open(
        &mut self,
        p: &Person,
        entry: u64,
        private: bool,
    ) -> Result<APk, FailedTransactionMetadata> {
        let (i, m) = self.open_ix(p, entry, private);
        self.send(&[i], &p.kp, &[]).map(|_| m)
    }

    pub fn join_ix(&self, p: &Person, m: APk, entry: u64, private: bool) -> Instruction {
        let opener = APk::new_from_array(self.match_state(m).inner.id.opener);
        ix(
            accounts::JoinMatch {
                payer: p.key,
                player_authority: p.key,
                seat_signer: p.key,
                config: config_pda(),
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                player_account: p.account,
                protections: p.protections(),
                match_state: m,
                pair: pair_pda(opener, p.account),
                system_program: anchor_lang::system_program::ID,
                opener_protections: protections_pda(&opener),
            },
            instruction::JoinMatch {
                game: GAME,
                entry,
                private,
            },
            vec![],
        )
    }

    pub fn join(
        &mut self,
        p: &Person,
        m: APk,
        entry: u64,
        private: bool,
    ) -> Result<(), FailedTransactionMetadata> {
        let i = self.join_ix(p, m, entry, private);
        self.send(&[i], &p.kp, &[])
    }

    /// Opens and joins a Match between `x` (opener) and `y`.
    pub fn paired(&mut self, x: &Person, y: &Person, entry: u64, private: bool) -> APk {
        let m = self.open(x, entry, private).expect("open_match");
        self.join(y, m, entry, private).expect("join_match");
        m
    }

    /// The remaining accounts a settle needs: both Accounts, the Tournaments, and the winner's TXP
    /// record and shard in `credit_to`.
    pub fn settle_remaining(
        &self,
        m: APk,
        winner: Option<APk>,
        credit_to: u64,
    ) -> Vec<AccountMeta> {
        let ms = self.match_state(m);
        let mut rem = vec![w(APk::new_from_array(ms.inner.a.player))];
        if let Some(b) = ms.inner.b {
            rem.push(w(APk::new_from_array(b.player)));
        }
        if let Some(winner) = winner {
            rem.push(r(tournament_pda(ms.inner.tournament)));
            if credit_to != ms.inner.tournament {
                rem.push(r(tournament_pda(credit_to)));
            }
            rem.push(w(record_pda(credit_to, winner)));
            rem.push(w(shard_of(credit_to, winner)));
        }
        rem
    }

    pub fn settle_ix(
        &self,
        m: APk,
        result: MatchResult,
        remaining: Vec<AccountMeta>,
    ) -> Instruction {
        ix(
            accounts::SettleMatch {
                game_authority: a(self.game_auth.pubkey()),
                payer: a(self.game_auth.pubkey()),
                config: config_pda(),
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                match_state: m,
                receipt: receipt_pda(m),
                system_program: anchor_lang::system_program::ID,
                event_authority: event_authority(),
                program: tesoro_core::ID,
            },
            instruction::SettleMatch { result },
            remaining,
        )
    }

    /// Settles with the accounts a public win in the pairing Tournament needs.
    pub fn settle(&mut self, m: APk, result: MatchResult) -> Result<(), FailedTransactionMetadata> {
        let n = self.match_state(m).inner.tournament;
        self.settle_in(m, result, n)
    }

    pub fn settle_in(
        &mut self,
        m: APk,
        result: MatchResult,
        credit_to: u64,
    ) -> Result<(), FailedTransactionMetadata> {
        let ms = self.match_state(m);
        let winner = match result {
            MatchResult::Opener => Some(APk::new_from_array(ms.inner.a.player)),
            MatchResult::Joiner => ms.inner.b.map(|b| APk::new_from_array(b.player)),
            _ => None,
        };
        let rem = self.settle_remaining(m, winner, credit_to);
        let i = self.settle_ix(m, result, rem);
        let auth = self.game_auth.insecure_clone();
        self.send(&[i], &auth, &[])
    }

    pub fn refund_ix(&self, caller: APk, payer: APk, m: APk) -> Instruction {
        let ms = self.match_state(m);
        let mut rem = vec![w(APk::new_from_array(ms.inner.a.player))];
        if let Some(b) = ms.inner.b {
            rem.push(w(APk::new_from_array(b.player)));
        }
        for side in [Some(ms.inner.a), ms.inner.b].into_iter().flatten() {
            if side.limit_from != 0 {
                rem.push(w(protections_pda(&APk::new_from_array(side.player))));
            }
        }
        ix(
            accounts::RefundMatch {
                caller,
                payer,
                game_record: game_record(GAME),
                game_program: GAME,
                program_data: a(program_data_address(s(GAME))),
                match_state: m,
                receipt: receipt_pda(m),
                system_program: anchor_lang::system_program::ID,
                event_authority: event_authority(),
                program: tesoro_core::ID,
            },
            instruction::RefundMatch {},
            rem,
        )
    }

    /// A refund asked for by `by` (who also pays the receipt).
    pub fn refund(&mut self, by: &Keypair, m: APk) -> Result<(), FailedTransactionMetadata> {
        let i = self.refund_ix(a(by.pubkey()), a(by.pubkey()), m);
        self.send(&[i], by, &[])
    }

    pub fn extend(&mut self, m: APk, new_deadline: i64) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::ExtendMatchDeadline {
                game_authority: a(self.game_auth.pubkey()),
                match_state: m,
            },
            instruction::ExtendMatchDeadline { new_deadline },
            vec![],
        );
        let auth = self.game_auth.insecure_clone();
        self.send(&[i], &auth, &[])
    }

    // ---- sending and reading ----

    pub fn send_admin(&mut self, ixs: &[Instruction]) -> Result<(), FailedTransactionMetadata> {
        let admin = self.admin.insecure_clone();
        self.send(ixs, &admin, &[])
    }

    pub fn send(
        &mut self,
        ixs: &[Instruction],
        payer: &Keypair,
        extra: &[&Keypair],
    ) -> Result<(), FailedTransactionMetadata> {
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
        match self.svm.send_transaction(tx) {
            Ok(meta) => {
                self.last_cu = meta.compute_units_consumed;
                self.last_inner = meta
                    .inner_instructions
                    .iter()
                    .flatten()
                    .map(|i| i.instruction.data.clone())
                    .collect();
                self.last_logs = meta.logs;
                Ok(())
            }
            Err(e) => {
                self.last_cu = e.meta.compute_units_consumed;
                Err(e)
            }
        }
    }

    /// The events the last transaction emitted by CPI, of type `E`.
    pub fn events<E: AnchorDeserialize + Discriminator>(&self) -> Vec<E> {
        self.last_inner
            .iter()
            .filter(|d| {
                d.len() > 16
                    && d[..8] == anchor_lang::event::EVENT_IX_TAG_LE[..]
                    && &d[8..16] == E::DISCRIMINATOR
            })
            .map(|d| E::deserialize(&mut &d[16..]).expect("event"))
            .collect()
    }

    pub fn load<T: AccountDeserialize>(&self, k: APk) -> T {
        let acct = self.svm.get_account(&s(k)).expect("account exists");
        T::try_deserialize(&mut acct.data.as_slice()).expect("deserialize")
    }
    pub fn exists(&self, k: APk) -> bool {
        self.svm.get_account(&s(k)).is_some_and(|a| a.lamports > 0)
    }
    pub fn lamports(&self, k: APk) -> u64 {
        self.svm.get_account(&s(k)).map_or(0, |a| a.lamports)
    }
    pub fn config(&self) -> Config {
        self.load(config_pda())
    }
    pub fn account(&self, p: &Person) -> TesoroAccount {
        self.load(p.account)
    }
    pub fn gemas(&self, p: &Person) -> u64 {
        self.account(p).gemas
    }
    pub fn match_state(&self, m: APk) -> MatchState {
        self.load(m)
    }
    pub fn tournament(&self, n: u64) -> Tournament {
        self.load(tournament_pda(n))
    }
    pub fn token(&self, k: APk) -> u64 {
        let acct = self.svm.get_account(&s(k)).expect("token account");
        spl_token::state::Account::unpack(&acct.data)
            .expect("token")
            .amount
    }
    pub fn supply(&self) -> u64 {
        let acct = self.svm.get_account(&s(usdo_mint())).expect("mint");
        spl_token::state::Mint::unpack(&acct.data)
            .expect("mint")
            .supply
    }
    pub fn txp(&self, n: u64, account: APk) -> Option<TxpRecord> {
        let k = record_pda(n, account);
        self.exists(k).then(|| self.load(k))
    }

    pub fn set_time(&mut self, t: i64) {
        self.svm.set_sysvar(&Clock {
            unix_timestamp: t,
            ..Clock::default()
        });
    }
    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }
}

/// The balances buy and cash-out tests compare.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Books {
    pub player_usdc: u64,
    pub player_usdo: u64,
    pub fee: u64,
    pub reserve: u64,
    pub supply: u64,
    pub pool: u64,
    pub gemas: u64,
}

impl Env {
    pub fn books(&self, p: &Person) -> Books {
        let n = self.config().latest_tournament;
        Books {
            player_usdc: self.token(p.usdc),
            player_usdo: self.token(p.usdo),
            fee: self.token(self.fee_account),
            reserve: self.token(reserve()),
            supply: self.supply(),
            pool: self.token(pool_pda(n)),
            gemas: self.gemas(p),
        }
    }
}
