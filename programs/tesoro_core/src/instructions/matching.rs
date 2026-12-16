//! Head-to-head Matches (spec "Matches"): open, join, the Game's settle, refunds, closing.
//!
//! A Match closes in one instruction: the settle (or refund) credits the Gemas, writes the winner's
//! TXP and the receipt. Both Players' Accounts, the Tournaments, the TXP record and its shard and
//! any Protections to release travel as remaining accounts, found by address, so a Game's settle
//! and refund CPIs keep their account lists and forward `remaining_accounts` as they are.

use crate::error::{core_err, lc_err, TesoroError};
use crate::ledger::lifecycle::{
    MatchId, MatchMeta, MatchRecord, Outcome, Party, Payout, Receipt, RefundBy, Stage, Terms,
};
use crate::ledger::{self, CoreError};
use crate::registry::LOADER_UPGRADEABLE;
use crate::state::*;
use crate::util::{acts_for, count_entry, now, release_entry};
use anchor_lang::prelude::*;
use anchor_lang::system_program;

/// A settlement receipt may be closed (rent back) this long after it was written.
pub const RECEIPT_KEEP_SECS: i64 = 14 * 24 * 60 * 60;

#[derive(Clone, Copy, AnchorSerialize, AnchorDeserialize)]
pub enum MatchResult {
    /// The entrant who opened the Match wins.
    Opener,
    /// The entrant who joined wins.
    Joiner,
    /// Nobody won and the Game calls it a draw: both entries back.
    Draw,
    /// Nobody won (neither checked in, both idle, a trivial draw): both entries back.
    NoShow,
}

impl MatchResult {
    fn outcome(self) -> Outcome {
        match self {
            MatchResult::Opener => Outcome::Winner(0),
            MatchResult::Joiner => Outcome::Winner(1),
            MatchResult::Draw => Outcome::Draw,
            MatchResult::NoShow => Outcome::NoShow,
        }
    }
}

/// The Game's deploy slot, or `None` when its program cannot be read (closed, or not an
/// upgradeable program). A ProgramData that is not the program's own is refused: it must not read
/// as "unlisted" or "the Game was upgraded".
fn deploy_slot(game_program: &AccountInfo, program_data: &AccountInfo) -> Result<Option<u64>> {
    match super::registry::read_deploy(game_program, program_data) {
        Ok(deploy) => Ok(Some(deploy.slot)),
        Err(_) => {
            let own =
                Pubkey::find_program_address(&[game_program.key.as_ref()], &LOADER_UPGRADEABLE).0;
            require!(
                game_program.owner != &LOADER_UPGRADEABLE || *program_data.key == own,
                TesoroError::GameProofInvalid
            );
            Ok(None)
        }
    }
}

/// Whether the Game counts as listed right now, and its deploy slot. While the admin's listing is
/// in force, a program that cannot be read is an error, not "unlisted".
pub(crate) fn listing(
    record: &GameRecord,
    game_program: &AccountInfo,
    program_data: &AccountInfo,
) -> Result<(bool, u64)> {
    let now = now()?;
    match deploy_slot(game_program, program_data)? {
        Some(slot) => Ok((record.is_listed(now, Some(slot)), slot)),
        None => {
            require!(record.listed_until <= now, TesoroError::GameProofInvalid);
            Ok((false, 0))
        }
    }
}

/// Whether the Game is still the build the Match opened under.
fn same_build(
    record: &GameRecord,
    m: &MatchState,
    game_program: &AccountInfo,
    program_data: &AccountInfo,
) -> Result<bool> {
    build_is(
        record,
        m.inner.deploy_slot,
        m.listing_epoch,
        game_program,
        program_data,
    )
}

/// Whether the Game is still the build opened at `opened` (its deploy slot then) under listing
/// epoch `epoch`.
pub(crate) fn build_is(
    record: &GameRecord,
    opened: u64,
    epoch: u32,
    game_program: &AccountInfo,
    program_data: &AccountInfo,
) -> Result<bool> {
    Ok(match deploy_slot(game_program, program_data)? {
        Some(slot) => record.same_build_at(opened, epoch, slot),
        None => opened == 0,
    })
}

/// Takes `entry` Gemas from the Account into a head-to-head Match, counting it against the Entry
/// Limit and the Account's open Matches.
fn take_entry(account: &mut TesoroAccount, protections: &AccountInfo, entry: u64) -> Result<i64> {
    require!(
        account.open_matches < MAX_OPEN_MATCHES,
        TesoroError::TooManyOpenMatches
    );
    account.open_matches = account
        .open_matches
        .checked_add(1)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    debit_entry(account, protections, entry)
}

/// Takes `entry` Gemas from the Account (refused on a Break or Self-Exclusion), counting it against
/// the Entry Limit; returns the period it counted in (zero: not counted).
pub(crate) fn debit_entry(
    account: &mut TesoroAccount,
    protections: &AccountInfo,
    entry: u64,
) -> Result<i64> {
    account.gemas = account
        .gemas
        .checked_sub(entry)
        .ok_or(TesoroError::NotEnoughGemas)?;
    count_entry(protections, entry)
}

// ---------------------------------------------------------------------------------------------
// Open and join
// ---------------------------------------------------------------------------------------------

/// Opens a Match. The wallet signs the entry; `seat_signer` is the seat key that plays this side
/// (the wallet passes itself when it wants none). `payer` pays the rent, returned at close.
#[derive(Accounts)]
#[instruction(game: Pubkey, entry: u64, n: u64)]
pub struct OpenMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub player_authority: Signer<'info>,
    pub seat_signer: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [V2, GAME_SEED, game.as_ref()], bump = game_record.bump)]
    pub game_record: Box<Account<'info, GameRecord>>,
    /// CHECK: the Game program; its loader state is read by `listing`.
    #[account(address = game)]
    pub game_program: UncheckedAccount<'info>,
    /// CHECK: the program's ProgramData; `listing` derives and checks it.
    pub program_data: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [V2, ACCOUNT_SEED, player_authority.key().as_ref()],
        bump = player_account.bump
    )]
    pub player_account: Box<Account<'info, TesoroAccount>>,
    /// CHECK: the Account's Protections address; empty when none is set.
    #[account(mut, seeds = [V2, PROTECTIONS_SEED, player_account.key().as_ref()], bump)]
    pub protections: UncheckedAccount<'info>,
    #[account(
        init,
        payer = payer,
        space = MatchState::SPACE,
        seeds = [V2, MATCH_SEED, player_account.key().as_ref(), &n.to_le_bytes()],
        bump
    )]
    pub match_state: Box<Account<'info, MatchState>>,
    pub system_program: Program<'info, System>,
}

/// `private`: a Challenge, whose winner takes both entries and no TXP. A public Match needs the Game
/// listed at its approved build and a Tournament opened.
pub(crate) fn open_match(
    ctx: Context<OpenMatch>,
    game: Pubkey,
    entry: u64,
    n: u64,
    private: bool,
    asset: u8,
) -> Result<()> {
    let a = &ctx.accounts;
    require!(
        n == a.player_account.next_match,
        TesoroError::InvalidAccount
    );
    let (listed, deploy_slot) = listing(
        &a.game_record,
        &a.game_program.to_account_info(),
        &a.program_data.to_account_info(),
    )?;
    if !private {
        require!(listed, TesoroError::PublicNeedsListing);
        require!(a.config.latest_tournament > 0, TesoroError::NoTournament);
    }
    let (opener, settle_authority, seat, epoch) = (
        a.player_account.key(),
        a.game_record.settle_authority,
        a.seat_signer.key(),
        a.game_record.listing_epoch,
    );
    let protections = a.protections.to_account_info();
    let account = &mut ctx.accounts.player_account;
    let limit_from = take_entry(account, &protections, entry)?;
    account.next_match = n.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?;
    let inner = MatchRecord::open(
        MatchId {
            opener: opener.to_bytes(),
            n,
        },
        MatchMeta { private, asset },
        game.to_bytes(),
        settle_authority.to_bytes(),
        deploy_slot,
        entry,
        Party {
            player: opener.to_bytes(),
            signer: seat.to_bytes(),
            limit_from,
        },
        now()?,
    )
    .map_err(lc_err)?;
    let payer = ctx.accounts.payer.key();
    let m = &mut ctx.accounts.match_state;
    m.bump = ctx.bumps.match_state;
    m.rules_version = RULES_VERSION;
    m.inner = inner;
    m.listing_epoch = epoch;
    m.payer = payer;
    Ok(())
}

/// Joins a Match on the terms the joiner signed (`game`, `entry`, `private`); a mismatch is refused.
#[derive(Accounts)]
#[instruction(game: Pubkey)]
pub struct JoinMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub player_authority: Signer<'info>,
    pub seat_signer: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [V2, GAME_SEED, game.as_ref()], bump = game_record.bump)]
    pub game_record: Box<Account<'info, GameRecord>>,
    /// CHECK: the Game program; its loader state is read.
    #[account(address = game)]
    pub game_program: UncheckedAccount<'info>,
    /// CHECK: the program's ProgramData; derived and checked when read.
    pub program_data: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [V2, ACCOUNT_SEED, player_authority.key().as_ref()],
        bump = player_account.bump
    )]
    pub player_account: Box<Account<'info, TesoroAccount>>,
    /// CHECK: the Account's Protections address; empty when none is set.
    #[account(mut, seeds = [V2, PROTECTIONS_SEED, player_account.key().as_ref()], bump)]
    pub protections: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [
            V2,
            MATCH_SEED,
            match_state.inner.id.opener.as_ref(),
            &match_state.inner.id.n.to_le_bytes()
        ],
        bump = match_state.bump
    )]
    pub match_state: Box<Account<'info, MatchState>>,
    #[account(
        init_if_needed,
        payer = payer,
        space = PairState::SPACE,
        seeds = [
            V2,
            PAIR_SEED,
            match_state.inner.id.opener.as_ref(),
            player_account.key().as_ref()
        ],
        bump
    )]
    pub pair: Box<Account<'info, PairState>>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn join_match(
    ctx: Context<JoinMatch>,
    game: Pubkey,
    entry: u64,
    private: bool,
) -> Result<()> {
    let a = &ctx.accounts;
    let ts = now()?;
    let (listed, _) = listing(
        &a.game_record,
        &a.game_program.to_account_info(),
        &a.program_data.to_account_info(),
    )?;
    require!(
        same_build(
            &a.game_record,
            &a.match_state,
            &a.game_program.to_account_info(),
            &a.program_data.to_account_info(),
        )?,
        TesoroError::GameUpgraded
    );
    if !a.match_state.inner.meta.private {
        require!(listed, TesoroError::PublicNeedsListing);
    }
    let (joiner, seat, opener, tournament, payer) = (
        a.player_account.key(),
        a.seat_signer.key(),
        Pubkey::new_from_array(a.match_state.inner.id.opener),
        a.config.latest_tournament,
        a.payer.key(),
    );
    let pair = &mut ctx.accounts.pair;
    if pair.window_start == 0 && pair.count == 0 {
        pair.bump = ctx.bumps.pair;
        pair.payer = payer;
        pair.opener = opener;
        pair.joiner = joiner;
    }
    require!(pair.record(ts), TesoroError::PairLimitReached);
    let protections = ctx.accounts.protections.to_account_info();
    let limit_from = take_entry(&mut ctx.accounts.player_account, &protections, entry)?;
    ctx.accounts
        .match_state
        .inner
        .join(
            Party {
                player: joiner.to_bytes(),
                signer: seat.to_bytes(),
                limit_from,
            },
            Terms {
                game: game.to_bytes(),
                entry,
                private,
            },
            tournament,
            ts,
        )
        .map_err(lc_err)
}

// ---------------------------------------------------------------------------------------------
// Closing a Match: settle and refund
// ---------------------------------------------------------------------------------------------

pub(crate) fn load<T: AccountDeserialize>(info: &AccountInfo) -> Result<T> {
    require_keys_eq!(*info.owner, crate::ID, TesoroError::InvalidAccount);
    let data = info.try_borrow_data()?;
    T::try_deserialize(&mut &data[..])
}

pub(crate) fn store<T: AccountSerialize>(info: &AccountInfo, value: &T) -> Result<()> {
    require!(info.is_writable, TesoroError::NotWritable);
    let mut data = info.try_borrow_mut_data()?;
    value.try_serialize(&mut &mut data[..])
}

pub(crate) fn find<'a, 'info>(
    infos: &'a [AccountInfo<'info>],
    key: &Pubkey,
) -> Result<&'a AccountInfo<'info>> {
    infos
        .iter()
        .find(|i| i.key == key)
        .ok_or_else(|| error!(TesoroError::MissingAccount))
}

/// Tournament `n` among `infos`, found at its address: its leading fields only.
fn tournament_of(infos: &[AccountInfo], n: u64) -> Result<TournamentHead> {
    let info = find(infos, &tournament_pda(n))?;
    require_keys_eq!(*info.owner, crate::ID, TesoroError::InvalidAccount);
    let data = info.try_borrow_data()?;
    let mut body = data
        .strip_prefix(Tournament::DISCRIMINATOR)
        .ok_or(TesoroError::InvalidAccount)?;
    Ok(TournamentHead::deserialize(&mut body)?)
}

/// Creates a PDA of this program owned by it, `payer` paying the rent (also when someone already
/// sent lamports to the address).
pub(crate) fn create_pda<'info>(
    payer: &AccountInfo<'info>,
    target: &AccountInfo<'info>,
    system: &AccountInfo<'info>,
    space: usize,
    seeds: &[&[u8]],
) -> Result<()> {
    let rent = Rent::get()?.minimum_balance(space);
    let signer = &[seeds];
    if target.lamports() == 0 {
        return system_program::create_account(
            CpiContext::new_with_signer(
                system.clone(),
                system_program::CreateAccount {
                    from: payer.clone(),
                    to: target.clone(),
                },
                signer,
            ),
            rent,
            space as u64,
            &crate::ID,
        );
    }
    let top_up = rent.saturating_sub(target.lamports());
    if top_up > 0 {
        system_program::transfer(
            CpiContext::new(
                system.clone(),
                system_program::Transfer {
                    from: payer.clone(),
                    to: target.clone(),
                },
            ),
            top_up,
        )?;
    }
    system_program::allocate(
        CpiContext::new_with_signer(
            system.clone(),
            system_program::Allocate {
                account_to_allocate: target.clone(),
            },
            signer,
        ),
        space as u64,
    )?;
    system_program::assign(
        CpiContext::new_with_signer(
            system.clone(),
            system_program::Assign {
                account_to_assign: target.clone(),
            },
            signer,
        ),
        &crate::ID,
    )
}

/// Adds `txp` to the winner's record in the Tournament a Match paired (or departed) in
/// `tournament` credits, creating the record (and its shard) on the first TXP; returns the
/// Tournament number.
pub(crate) fn credit_txp<'info>(
    infos: &[AccountInfo<'info>],
    payer: &AccountInfo<'info>,
    system: &AccountInfo<'info>,
    config: &Config,
    tournament: u64,
    winner: &Pubkey,
    txp: u64,
) -> Result<u64> {
    // A record must advance the seal cursor so start order identifies seal order.
    require!(txp > 0, TesoroError::WrongRecord);
    let ts = now()?;
    let paired = tournament_of(infos, tournament)?.window();
    let latest = if paired.takes_txp(ts) || config.latest_tournament == tournament {
        None
    } else {
        Some(tournament_of(infos, config.latest_tournament)?.window())
    };
    let n = ledger::credited(Some(paired), latest, ts)
        .ok_or(core_err(CoreError::NoRunningTournament))?;
    let n_le = n.to_le_bytes();

    let k = ledger::shard_of(&winner.to_bytes());
    let (shard_key, shard_bump) = shard_pda(n, k);
    let shard_info = find(infos, &shard_key)?;
    let mut shard = if shard_info.owner == &crate::ID {
        load::<TxpShard>(shard_info)?
    } else {
        create_pda(
            payer,
            shard_info,
            system,
            TxpShard::SPACE,
            &[V2, SHARD_SEED, &n_le, &[k], &[shard_bump]],
        )?;
        TxpShard {
            bump: shard_bump,
            n,
            index: k,
            records: 0,
            total_txp: 0,
            sealed: 0,
            payer: payer.key(),
        }
    };

    let (record_key, record_bump) = txp_record_pda(n, winner);
    let record_info = find(infos, &record_key)?;
    let mut record = if record_info.owner == &crate::ID {
        load::<TxpRecord>(record_info)?
    } else {
        create_pda(
            payer,
            record_info,
            system,
            TxpRecord::SPACE,
            &[V2, TXP_SEED, &n_le, winner.as_ref(), &[record_bump]],
        )?;
        shard.records = shard
            .records
            .checked_add(1)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        TxpRecord {
            bump: record_bump,
            n,
            account: *winner,
            txp: 0,
            sealed_start: 0,
            sealed: false,
            excluded: false,
            payer: payer.key(),
        }
    };
    record.txp = record
        .txp
        .checked_add(txp)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    shard.total_txp = shard
        .total_txp
        .checked_add(txp)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    store(record_info, &record)?;
    store(shard_info, &shard)?;
    Ok(n)
}

/// What every closing instruction shares: the accounts it reaches and the payout to apply.
struct Closing<'a, 'info> {
    infos: &'a [AccountInfo<'info>],
    payer: &'a AccountInfo<'info>,
    system: &'a AccountInfo<'info>,
    config: Option<&'a Config>,
    match_key: Pubkey,
    receipt: &'a mut Account<'info, SettlementReceipt>,
    receipt_bump: u8,
}

/// Credits the Accounts, writes the TXP, releases Entry Limits and writes the receipt. Returns the
/// events to emit.
fn apply(c: Closing, m: &MatchRecord, payout: Payout) -> Result<(MatchClosed, Option<MatchWon>)> {
    let ts = now()?;
    let sides = [Some(m.a), m.b];
    for (side, credit) in sides.iter().zip(payout.credit) {
        let Some(party) = side else { continue };
        let key = Pubkey::new_from_array(party.player);
        let info = find(c.infos, &key)?;
        let mut account = load::<TesoroAccount>(info)?;
        account.gemas = account
            .gemas
            .checked_add(credit)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        account.open_matches = account
            .open_matches
            .checked_sub(1)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        store(info, &account)?;
        if payout.kind.releases_entry() {
            release_entry(c.infos, &key, m.entry, party.limit_from)?;
        }
    }
    let winner = payout.winner();
    let mut tournament = 0;
    if let (Some(w), true) = (winner, payout.txp > 0) {
        let config = c.config.ok_or(TesoroError::MissingAccount)?;
        let party = sides
            .get(usize::from(w))
            .copied()
            .flatten()
            .ok_or(TesoroError::InvalidStage)?;
        tournament = credit_txp(
            c.infos,
            c.payer,
            c.system,
            config,
            m.tournament,
            &Pubkey::new_from_array(party.player),
            payout.txp,
        )?;
    }
    c.receipt.bump = c.receipt_bump;
    c.receipt.match_key = c.match_key;
    c.receipt.payer = c.payer.key();
    c.receipt.receipt = Receipt {
        id: m.id,
        kind: payout.kind,
        at: ts,
    };
    let player =
        |side: Option<Party>| side.map_or(Pubkey::default(), |p| Pubkey::new_from_array(p.player));
    let players = sides.map(player);
    let [a_player, b_player] = players;
    let of = |i: u8| players.get(usize::from(i)).copied();
    let closed = MatchClosed {
        opener: Pubkey::new_from_array(m.id.opener),
        n: m.id.n,
        game: Pubkey::new_from_array(m.game),
        kind: payout.kind.code(),
        winner: winner.unwrap_or(u8::MAX),
        entry: m.entry,
        private: m.meta.private,
        asset: m.meta.asset,
        a_player,
        b_player,
        opened_at: m.opened_at,
        ts,
    };
    let won = match winner {
        None => None,
        Some(w) => Some(MatchWon {
            opener: closed.opener,
            n: closed.n,
            game: closed.game,
            entry: m.entry,
            player: of(w).ok_or(TesoroError::InvalidStage)?,
            loser: of(w ^ 1).ok_or(TesoroError::InvalidStage)?,
            private: m.meta.private,
            gemas: *payout
                .credit
                .get(usize::from(w))
                .ok_or(TesoroError::InvalidStage)?,
            txp: payout.txp,
            tournament,
            asset: m.meta.asset,
            opened_at: m.opened_at,
            ts,
        }),
    };
    Ok((closed, won))
}

/// The Game's result. Signed by the Game's settle authority (its PDA, by CPI). Remaining accounts:
/// both Players' Accounts; for a public win also the Tournament stored at pairing (and, after its
/// seal grace, the latest one), the winner's TXP record and its shard.
#[event_cpi]
#[derive(Accounts)]
pub struct SettleMatch<'info> {
    pub game_authority: Signer<'info>,
    /// Pays the receipt and, on a first win in a Tournament, the TXP record (and shard).
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        seeds = [V2, GAME_SEED, match_state.inner.game.as_ref()],
        bump = game_record.bump
    )]
    pub game_record: Box<Account<'info, GameRecord>>,
    /// CHECK: the Game program (address checked against the Match).
    #[account(address = Pubkey::new_from_array(match_state.inner.game))]
    pub game_program: UncheckedAccount<'info>,
    /// CHECK: the program's ProgramData; derived and checked when read.
    pub program_data: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [
            V2,
            MATCH_SEED,
            match_state.inner.id.opener.as_ref(),
            &match_state.inner.id.n.to_le_bytes()
        ],
        bump = match_state.bump
    )]
    pub match_state: Box<Account<'info, MatchState>>,
    #[account(
        init,
        payer = payer,
        space = SettlementReceipt::SPACE,
        seeds = [V2, RECEIPT_SEED, match_state.key().as_ref()],
        bump
    )]
    pub receipt: Box<Account<'info, SettlementReceipt>>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn settle_match<'info>(
    ctx: Context<'_, '_, 'info, 'info, SettleMatch<'info>>,
    result: MatchResult,
) -> Result<()> {
    let a = &ctx.accounts;
    require_keys_eq!(
        a.game_authority.key(),
        Pubkey::new_from_array(a.match_state.inner.settle_authority),
        TesoroError::Unauthorized
    );
    let build = same_build(
        &a.game_record,
        &a.match_state,
        &a.game_program.to_account_info(),
        &a.program_data.to_account_info(),
    )?;
    let ts = now()?;
    let payout = ctx
        .accounts
        .match_state
        .inner
        .settle(result.outcome(), build, ts)
        .map_err(lc_err)?;
    let m = ctx.accounts.match_state.inner;
    let match_key = ctx.accounts.match_state.key();
    let config: Config = (**ctx.accounts.config).clone();
    let payer = ctx.accounts.payer.to_account_info();
    let system = ctx.accounts.system_program.to_account_info();
    let (closed, won) = apply(
        Closing {
            infos: ctx.remaining_accounts,
            payer: &payer,
            system: &system,
            config: Some(&config),
            match_key,
            receipt: &mut ctx.accounts.receipt,
            receipt_bump: ctx.bumps.receipt,
        },
        &m,
        payout,
    )?;
    emit_cpi!(closed);
    if let Some(won) = won {
        emit_cpi!(won);
    }
    Ok(())
}

/// A refund. The Game (its settle authority) may refund at any time; the opener (wallet or seat
/// key) may withdraw before a join; anyone may refund once the deadline has passed, or at once when
/// the Game's build changed. Remaining accounts: both Players' Accounts and, for a refund that gives
/// the entries back to the Entry Limit, the Protections of each side that counted one.
#[event_cpi]
#[derive(Accounts)]
pub struct RefundMatch<'info> {
    pub caller: Signer<'info>,
    /// Pays the receipt's rent.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        seeds = [V2, GAME_SEED, match_state.inner.game.as_ref()],
        bump = game_record.bump
    )]
    pub game_record: Box<Account<'info, GameRecord>>,
    /// CHECK: the Game program (address checked against the Match).
    #[account(address = Pubkey::new_from_array(match_state.inner.game))]
    pub game_program: UncheckedAccount<'info>,
    /// CHECK: the program's ProgramData; derived and checked when read.
    pub program_data: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [
            V2,
            MATCH_SEED,
            match_state.inner.id.opener.as_ref(),
            &match_state.inner.id.n.to_le_bytes()
        ],
        bump = match_state.bump
    )]
    pub match_state: Box<Account<'info, MatchState>>,
    #[account(
        init,
        payer = payer,
        space = SettlementReceipt::SPACE,
        seeds = [V2, RECEIPT_SEED, match_state.key().as_ref()],
        bump
    )]
    pub receipt: Box<Account<'info, SettlementReceipt>>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn refund_match<'info>(
    ctx: Context<'_, '_, 'info, 'info, RefundMatch<'info>>,
) -> Result<()> {
    let a = &ctx.accounts;
    let caller = a.caller.key();
    let m = &a.match_state.inner;
    let by = if caller == Pubkey::new_from_array(m.settle_authority) {
        RefundBy::Game
    } else if acts_for(
        &Pubkey::new_from_array(m.a.player),
        &caller,
        &Pubkey::new_from_array(m.a.signer),
    ) {
        RefundBy::Opener
    } else {
        RefundBy::Anyone
    };
    let build = same_build(
        &a.game_record,
        &a.match_state,
        &a.game_program.to_account_info(),
        &a.program_data.to_account_info(),
    )?;
    let ts = now()?;
    let payout = ctx
        .accounts
        .match_state
        .inner
        .refund(by, build, ts)
        .map_err(lc_err)?;
    let m = ctx.accounts.match_state.inner;
    let match_key = ctx.accounts.match_state.key();
    let payer = ctx.accounts.payer.to_account_info();
    let system = ctx.accounts.system_program.to_account_info();
    let (closed, _) = apply(
        Closing {
            infos: ctx.remaining_accounts,
            payer: &payer,
            system: &system,
            config: None,
            match_key,
            receipt: &mut ctx.accounts.receipt,
            receipt_bump: ctx.bumps.receipt,
        },
        &m,
        payout,
    )?;
    emit_cpi!(closed);
    Ok(())
}

/// Anyone: closes a finished Match's account and returns its rent to whoever paid it.
#[derive(Accounts)]
pub struct CloseMatch<'info> {
    pub caller: Signer<'info>,
    #[account(
        mut,
        close = payer,
        seeds = [
            V2,
            MATCH_SEED,
            match_state.inner.id.opener.as_ref(),
            &match_state.inner.id.n.to_le_bytes()
        ],
        bump = match_state.bump,
        constraint = match_state.inner.stage() == Stage::Closed @ TesoroError::InvalidStage
    )]
    pub match_state: Box<Account<'info, MatchState>>,
    /// CHECK: receives the rent; must be the key that paid it.
    #[account(mut, address = match_state.payer)]
    pub payer: UncheckedAccount<'info>,
}

pub(crate) fn close_match(_ctx: Context<CloseMatch>) -> Result<()> {
    Ok(())
}

/// Anyone: closes a receipt `RECEIPT_KEEP_SECS` after it was written; the rent goes to its payer.
#[derive(Accounts)]
pub struct CloseReceipt<'info> {
    pub caller: Signer<'info>,
    #[account(
        mut,
        close = payer,
        seeds = [V2, RECEIPT_SEED, receipt.match_key.as_ref()],
        bump = receipt.bump
    )]
    pub receipt: Account<'info, SettlementReceipt>,
    /// CHECK: receives the rent; must be the key that paid it.
    #[account(mut, address = receipt.payer)]
    pub payer: UncheckedAccount<'info>,
}

pub(crate) fn close_receipt(ctx: Context<CloseReceipt>) -> Result<()> {
    require!(
        now()?
            >= ctx
                .accounts
                .receipt
                .receipt
                .at
                .saturating_add(RECEIPT_KEEP_SECS),
        TesoroError::ReceiptTooYoung
    );
    Ok(())
}

/// The Game moves a live Match's deadline out (its settle stays possible until then).
#[derive(Accounts)]
pub struct ExtendMatchDeadline<'info> {
    pub game_authority: Signer<'info>,
    #[account(
        mut,
        seeds = [
            V2,
            MATCH_SEED,
            match_state.inner.id.opener.as_ref(),
            &match_state.inner.id.n.to_le_bytes()
        ],
        bump = match_state.bump
    )]
    pub match_state: Box<Account<'info, MatchState>>,
}

pub(crate) fn extend_match_deadline(
    ctx: Context<ExtendMatchDeadline>,
    new_deadline: i64,
) -> Result<()> {
    let m = &mut ctx.accounts.match_state;
    require_keys_eq!(
        ctx.accounts.game_authority.key(),
        Pubkey::new_from_array(m.inner.settle_authority),
        TesoroError::Unauthorized
    );
    m.inner
        .extend_deadline(new_deadline, now()?)
        .map_err(lc_err)
}

/// Anyone: closes a pair record whose window has passed; the rent goes to its payer.
#[derive(Accounts)]
pub struct ClosePair<'info> {
    pub caller: Signer<'info>,
    #[account(
        mut,
        close = payer,
        seeds = [V2, PAIR_SEED, pair.opener.as_ref(), pair.joiner.as_ref()],
        bump = pair.bump
    )]
    pub pair: Account<'info, PairState>,
    /// CHECK: receives the rent; must be the key that paid it.
    #[account(mut, address = pair.payer)]
    pub payer: UncheckedAccount<'info>,
}

pub(crate) fn close_pair(ctx: Context<ClosePair>) -> Result<()> {
    require!(
        now()?
            >= ctx
                .accounts
                .pair
                .window_start
                .saturating_add(PAIR_WINDOW_SECS),
        TesoroError::PairWindowOpen
    );
    Ok(())
}
