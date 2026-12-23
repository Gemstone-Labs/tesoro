//! tesoro_core as the Game suites drive it: a Config with a USDC mint and Tournament 1, Players
//! with Gemas, open and join, and the remaining accounts a Game forwards to the settle or refund.
//! Shared by the Game test crates through `#[path]`, so none of them repeats core account lists.
#![allow(dead_code)]

use anchor_lang::prelude::Pubkey as APk;
use anchor_lang::solana_program::program_option::COption;
use anchor_lang::solana_program::program_pack::Pack;
use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use anchor_spl::token::{spl_token, ID as TOKEN_PROGRAM_ID};
use litesvm::types::FailedTransactionMetadata;
use litesvm::LiteSVM;
use solana_sdk::account::Account;
use solana_sdk::clock::Clock;
use solana_sdk::instruction::{AccountMeta, Instruction};
use solana_sdk::pubkey::Pubkey as Pk;
use solana_sdk::signature::Keypair;
use solana_sdk::signer::Signer;
use solana_sdk::transaction::Transaction;
use tesoro_core::ledger::lifecycle::Stage;
use tesoro_core::ledger::{PrizeRulesData, Settings, GEMA, USDO};
use tesoro_core::state::*;

pub type Failed = FailedTransactionMetadata;

/// The USDC mint `init_core` writes (any key: the Config pins whichever mint it is given).
pub const USDC_MINT: APk = APk::new_from_array([0x55; 32]);
/// The fee account `init_core` writes.
pub const FEE_ACCOUNT: APk = APk::new_from_array([0xFE; 32]);

fn a(p: Pk) -> APk {
    APk::new_from_array(p.to_bytes())
}
fn s(p: APk) -> Pk {
    Pk::new_from_array(p.to_bytes())
}
pub fn pda(seeds: &[&[u8]]) -> APk {
    APk::find_program_address(seeds, &tesoro_core::ID).0
}

fn ix(accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
    Instruction {
        program_id: s(tesoro_core::ID),
        accounts: accounts
            .to_account_metas(None)
            .into_iter()
            .map(|m| AccountMeta {
                pubkey: s(m.pubkey),
                is_signer: m.is_signer,
                is_writable: m.is_writable,
            })
            .collect(),
        data: data.data(),
    }
}

fn send_with(
    svm: &mut LiteSVM,
    payer: &Keypair,
    also: Option<&Keypair>,
    ixs: &[Instruction],
) -> Result<(), Failed> {
    svm.expire_blockhash();
    let mut signers = vec![payer];
    signers.extend(also);
    let tx = Transaction::new_signed_with_payer(
        ixs,
        Some(&payer.pubkey()),
        &signers,
        svm.latest_blockhash(),
    );
    svm.send_transaction(tx).map(drop)
}

fn put(svm: &mut LiteSVM, key: APk, data: Vec<u8>) {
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

fn put_token(svm: &mut LiteSVM, key: APk, mint: APk, owner: APk, amount: u64) {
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
    put(svm, key, data);
}

/// Long Tournaments, so a Game suite's clock never runs past Tournament 1.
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
        tournament_secs: 365 * 24 * 60 * 60,
        seal_grace_secs: 60 * 60,
        review_secs: 24 * 60 * 60,
        claim_secs: 30 * 24 * 60 * 60,
    }
}

/// Initialises the Config (a USDC mint and fee account written directly) and opens Tournament 1
/// at the current clock.
pub fn init_core(svm: &mut LiteSVM, admin: &Keypair) {
    let mut mint = vec![0u8; spl_token::state::Mint::LEN];
    spl_token::state::Mint {
        mint_authority: COption::Some(a(admin.pubkey())),
        supply: 0,
        decimals: 6,
        is_initialized: true,
        freeze_authority: COption::None,
    }
    .pack_into_slice(&mut mint);
    put(svm, USDC_MINT, mint);
    put_token(svm, FEE_ACCOUNT, USDC_MINT, a(admin.pubkey()), 0);
    let admin_key = a(admin.pubkey());
    // The admin deployed core: only its upgrade authority creates the Config.
    let core_data = s(program_data(tesoro_core::ID));
    let mut pd = svm.get_account(&core_data).expect("core program data");
    pd.data[12] = 1;
    pd.data[13..45].copy_from_slice(admin_key.as_ref());
    svm.set_account(core_data, pd)
        .expect("set core program data");
    let init = ix(
        tesoro_core::accounts::InitializeConfig {
            admin: admin_key,
            program: tesoro_core::ID,
            program_data: program_data(tesoro_core::ID),
            config: pda(&[V2, CONFIG_SEED]),
            authority: authority_pda(),
            usdc_mint: USDC_MINT,
            usdo_mint: pda(&[V2, USDO_MINT_SEED]),
            reserve: pda(&[V2, RESERVE_SEED]),
            rollover: pda(&[V2, ROLLOVER_SEED]),
            fee_account: FEE_ACCOUNT,
            token_program: TOKEN_PROGRAM_ID,
            system_program: anchor_lang::system_program::ID,
        },
        tesoro_core::instruction::InitializeConfig {
            settings: settings(),
            kyc_authority: APk::default(),
        },
    );
    let open = ix(
        tesoro_core::accounts::OpenTournament {
            payer: admin_key,
            config: pda(&[V2, CONFIG_SEED]),
            previous: None,
            tournament: tournament_pda(1),
            pool: pool_pda(1),
            usdo_mint: pda(&[V2, USDO_MINT_SEED]),
            authority: authority_pda(),
            token_program: TOKEN_PROGRAM_ID,
            system_program: anchor_lang::system_program::ID,
        },
        tesoro_core::instruction::OpenTournament { n: 1 },
    );
    send_with(svm, admin, None, &[init, open]).expect("init core");
}

/// Creates the wallet's Account (the wallet pays) and returns its address.
pub fn create_account(svm: &mut LiteSVM, wallet: &Keypair) -> APk {
    let key = a(wallet.pubkey());
    let account = account_of(key);
    let create = ix(
        tesoro_core::accounts::CreateAccount {
            authority: key,
            account,
            invite_gate: pda(&[V2, INVITE_GATE_SEED]),
            payer: key,
            sponsor: None,
            system_program: anchor_lang::system_program::ID,
        },
        tesoro_core::instruction::CreateAccount {},
    );
    send_with(svm, wallet, None, &[create]).expect("create account");
    account
}

/// Buys `gemas` (whole Gemas, base units) for the wallet with USDC written into a fresh account.
pub fn buy_gemas(svm: &mut LiteSVM, wallet: &Keypair, gemas: u64) {
    let key = a(wallet.pubkey());
    let usdc = APk::new_unique();
    put_token(svm, usdc, USDC_MINT, key, gemas);
    let n = load::<Config>(svm, pda(&[V2, CONFIG_SEED])).latest_tournament;
    let account = account_of(key);
    let buy = ix(
        tesoro_core::accounts::BuyGemas {
            wallet: key,
            account,
            protections: protections_pda(&account),
            config: pda(&[V2, CONFIG_SEED]),
            tournament: tournament_pda(n),
            pool: pool_pda(n),
            source: usdc,
            reserve: pda(&[V2, RESERVE_SEED]),
            fee_account: FEE_ACCOUNT,
            usdo_mint: pda(&[V2, USDO_MINT_SEED]),
            authority: authority_pda(),
            token_program: TOKEN_PROGRAM_ID,
        },
        tesoro_core::instruction::BuyGemas {
            amount: gemas,
            max_fee_bps: 10_000,
            pay_with: PayWith::Usdc,
        },
    );
    send_with(svm, wallet, None, &[buy]).expect("buy gemas");
}

/// A Match, as the Game suites hold it.
#[derive(Clone, Copy, Debug)]
pub struct MatchRef {
    pub key: APk,
    pub opener: APk,
    pub n: u64,
}

pub fn account_of(authority: APk) -> APk {
    account_pda(&authority)
}

pub fn game_record(game: APk) -> APk {
    pda(&[V2, GAME_SEED, game.as_ref()])
}

pub fn receipt_of(m: APk) -> APk {
    pda(&[V2, RECEIPT_SEED, m.as_ref()])
}

pub fn program_data(game: APk) -> APk {
    APk::find_program_address(
        &[game.as_ref()],
        &anchor_lang::solana_program::bpf_loader_upgradeable::ID,
    )
    .0
}

pub fn load<T: AccountDeserialize>(svm: &LiteSVM, k: APk) -> T {
    let acct = svm.get_account(&s(k)).expect("account exists");
    T::try_deserialize(&mut acct.data.as_slice()).expect("deserialize")
}

pub fn match_state(svm: &LiteSVM, m: &MatchRef) -> MatchState {
    load(svm, m.key)
}

pub fn stage(svm: &LiteSVM, m: &MatchRef) -> Stage {
    match_state(svm, m).inner.stage()
}

pub fn gemas(svm: &LiteSVM, account: APk) -> u64 {
    load::<TesoroAccount>(svm, account).gemas
}

/// The TXP `account` holds in Tournament `n` (0 without a record).
pub fn txp(svm: &LiteSVM, n: u64, account: APk) -> u64 {
    let k = txp_record_pda(n, &account).0;
    svm.get_account(&s(k))
        .filter(|a| a.lamports > 0)
        .map_or(0, |a| {
            TxpRecord::try_deserialize(&mut a.data.as_slice())
                .expect("record")
                .txp
        })
}

/// Opens a Match for `game`; `private` makes it a Challenge.
pub fn open_match(
    svm: &mut LiteSVM,
    player: &Keypair,
    game: APk,
    entry: u64,
    private: bool,
    asset: u8,
) -> Result<MatchRef, Failed> {
    open_match_keyed(svm, player, None, game, entry, private, asset)
}

/// [`open_match`] naming `seat_key` as the Player's seat signer (the wallet when `None`).
pub fn open_match_keyed(
    svm: &mut LiteSVM,
    player: &Keypair,
    seat_key: Option<&Keypair>,
    game: APk,
    entry: u64,
    private: bool,
    asset: u8,
) -> Result<MatchRef, Failed> {
    let authority = a(player.pubkey());
    let account = account_of(authority);
    let n = load::<TesoroAccount>(svm, account).next_match;
    let key = pda(&[V2, MATCH_SEED, account.as_ref(), &n.to_le_bytes()]);
    let open = ix(
        tesoro_core::accounts::OpenMatch {
            payer: authority,
            player_authority: authority,
            seat_signer: seat_key.map_or(authority, |k| a(k.pubkey())),
            config: pda(&[V2, CONFIG_SEED]),
            game_record: game_record(game),
            game_program: game,
            program_data: program_data(game),
            player_account: account,
            protections: protections_pda(&account),
            match_state: key,
            system_program: anchor_lang::system_program::ID,
        },
        tesoro_core::instruction::OpenMatch {
            game,
            entry,
            n,
            private,
            asset,
            opponent: None,
        },
    );
    send_with(svm, player, seat_key, &[open])?;
    Ok(MatchRef {
        key,
        opener: account,
        n,
    })
}

/// Joins `m` on the terms it was opened with.
pub fn join_match(
    svm: &mut LiteSVM,
    player: &Keypair,
    m: &MatchRef,
    game: APk,
) -> Result<(), Failed> {
    join_match_keyed(svm, player, None, m, game)
}

/// [`join_match`] naming `seat_key` as the Player's seat signer (the wallet when `None`).
pub fn join_match_keyed(
    svm: &mut LiteSVM,
    player: &Keypair,
    seat_key: Option<&Keypair>,
    m: &MatchRef,
    game: APk,
) -> Result<(), Failed> {
    let authority = a(player.pubkey());
    let account = account_of(authority);
    let state = match_state(svm, m);
    let join = ix(
        tesoro_core::accounts::JoinMatch {
            payer: authority,
            player_authority: authority,
            seat_signer: seat_key.map_or(authority, |k| a(k.pubkey())),
            config: pda(&[V2, CONFIG_SEED]),
            game_record: game_record(game),
            game_program: game,
            program_data: program_data(game),
            player_account: account,
            protections: protections_pda(&account),
            match_state: m.key,
            pair: pda(&[V2, PAIR_SEED, &state.inner.id.opener, account.as_ref()]),
            system_program: anchor_lang::system_program::ID,
            opener_protections: protections_pda(&APk::new_from_array(state.inner.id.opener)),
        },
        tesoro_core::instruction::JoinMatch {
            game,
            entry: state.inner.entry,
            private: state.inner.meta.private,
        },
    );
    send_with(svm, player, seat_key, &[join])
}

/// Every account a Game's settle or refund of `m` may need, whatever the result: both Players'
/// Accounts and Protections, the pairing and latest Tournaments, and both Players' TXP records and
/// shards in the Tournament a win would credit now.
pub fn close_remaining(svm: &LiteSVM, m: &MatchRef) -> Vec<AccountMeta> {
    let st = match_state(svm, m).inner;
    let players: Vec<APk> = [Some(st.a), st.b]
        .into_iter()
        .flatten()
        .map(|p| APk::new_from_array(p.player))
        .collect();
    let mut out: Vec<AccountMeta> = players
        .iter()
        .map(|p| AccountMeta::new(s(*p), false))
        .collect();
    for p in &players {
        if svm.get_account(&s(protections_pda(p))).is_some() {
            out.push(AccountMeta::new(s(protections_pda(p)), false));
        }
    }
    if st.meta.private || st.b.is_none() {
        return out;
    }
    let latest = load::<Config>(svm, pda(&[V2, CONFIG_SEED])).latest_tournament;
    let paired: Tournament = load(svm, tournament_pda(st.tournament));
    let now = svm.get_sysvar::<Clock>().unix_timestamp;
    let credit = if now < paired.end.saturating_add(paired.rules.seal_grace_secs) {
        st.tournament
    } else {
        latest
    };
    out.push(AccountMeta::new_readonly(
        s(tournament_pda(st.tournament)),
        false,
    ));
    if latest != st.tournament {
        out.push(AccountMeta::new_readonly(s(tournament_pda(latest)), false));
    }
    for p in &players {
        out.push(AccountMeta::new(s(txp_record_pda(credit, p).0), false));
        let shard = shard_pda(credit, tesoro_core::ledger::shard_of(&p.to_bytes())).0;
        if !out.iter().any(|m| m.pubkey == s(shard)) {
            out.push(AccountMeta::new(s(shard), false));
        }
    }
    out
}

/// Closes a finished Match; its rent goes back to whoever paid it.
pub fn close_match(svm: &mut LiteSVM, caller: &Keypair, m: &MatchRef) -> Result<(), Failed> {
    let st = match_state(svm, m);
    let close = ix(
        tesoro_core::accounts::CloseMatch {
            caller: a(caller.pubkey()),
            match_state: m.key,
            payer: st.payer,
        },
        tesoro_core::instruction::CloseMatch {},
    );
    send_with(svm, caller, None, &[close])
}

/// One Gema in base units, the smallest ladder entry.
pub const ONE_GEMA: u64 = GEMA;
