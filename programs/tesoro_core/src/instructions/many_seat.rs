//! Many-seat Matches on the paid-entry core (ADR 0015, ticket 04): a public car of up to 100
//! seats, Railcar's. The rules are in `ledger::many_seat`.
//!
//! * **Accounts.** The car is a `ManySeatMatch` at `["v2", "match", opener, n]` (the opener's
//!   `next_match`, as head-to-head). Seats are in `SeatPage`s `["v2", "seat_page", match, page]`,
//!   ten each, created in order by the join that needs one. Each seated Account has a `SeatMark`
//!   `["v2", "seat", match, account]`: one seat per Account per car.
//! * **Entry.** A join takes the entry from the Player's Gemas and counts it against the Entry
//!   Limit, as a head-to-head join does, but not against the Account's open Matches: a car's
//!   result never touches its riders' Accounts.
//! * **Result.** `Placed` burns every entry aboard and writes the placed Players' TXP (records,
//!   shards and Tournaments are remaining accounts found by address, as head-to-head; the placed
//!   seats' pages too). `Refund`, and every refund, writes the receipt and pays the seats back
//!   page by page (`refund_many_seat_page`, anyone).

use crate::error::{seat_err, TesoroError};
use crate::instructions::matching::{
    build_since, create_pda, credit_txp, debit_entry, find, listing, load, recorded_slot,
    require_listed, require_same_build, store,
};
use crate::ledger::lifecycle::{Receipt, RunKind};
use crate::ledger::many_seat::{
    page_of, seat_index, slot_of, CarRefundBy, ManySeatRecord, SeatState,
};
use crate::ledger::Build;
use crate::state::*;
use crate::util::{acts_for, is_away, now, release_entry};
use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_lang::Discriminator;

/// The Game's result for a departed car. Only two shapes exist: every seat refunded with no TXP,
/// or no refund and the last one to three off placed (core computes their TXP).
#[derive(Clone, Debug, PartialEq, Eq, AnchorSerialize, AnchorDeserialize)]
pub enum ManySeatResult {
    /// Nobody placed (nobody Jumped, no draw came, the rollup stalled): every entry back.
    Refund,
    /// Core seat indexes of the last one to three off, last off first.
    Placed { seats: Vec<u8> },
}

/// The bytes after the discriminator of an account of exactly `space` bytes that starts with
/// `disc`.
fn body_of<'a>(data: &'a [u8], space: usize, disc: &[u8]) -> Option<&'a [u8]> {
    if data.len() != space {
        return None;
    }
    data.strip_prefix(disc)
}

fn page_body(data: &[u8]) -> Option<&[u8]> {
    body_of(data, SeatPage::SPACE, SeatPage::DISCRIMINATOR)
}

/// Checks that `data` is a seat page naming `car` and `index`.
fn check_page(data: &[u8], car: &Pubkey, index: u8) -> Result<()> {
    let page = page_body(data)
        .and_then(|body| bytemuck::try_from_bytes::<SeatPage>(body).ok())
        .ok_or(TesoroError::InvalidAccount)?;
    require!(
        page.match_key == car.to_bytes() && page.index == index,
        TesoroError::InvalidAccount
    );
    Ok(())
}

/// The seat page in `info`, writable: this program's, naming `car` and `index`.
fn page_mut<'a>(
    info: &'a AccountInfo,
    car: &Pubkey,
    index: u8,
) -> Result<std::cell::RefMut<'a, SeatPage>> {
    require_keys_eq!(*info.owner, crate::ID, TesoroError::InvalidAccount);
    require!(info.is_writable, TesoroError::NotWritable);
    let data = info.try_borrow_mut_data()?;
    check_page(&data, car, index)?;
    std::cell::RefMut::filter_map(data, |d| {
        let body = d.get_mut(DISC..SeatPage::SPACE)?;
        bytemuck::try_from_bytes_mut::<SeatPage>(body).ok()
    })
    .map_err(|_| error!(TesoroError::InvalidAccount))
}

/// Read-only [`page_mut`].
fn page_ref<'a>(
    info: &'a AccountInfo,
    car: &Pubkey,
    index: u8,
) -> Result<std::cell::Ref<'a, SeatPage>> {
    require_keys_eq!(*info.owner, crate::ID, TesoroError::InvalidAccount);
    let data = info.try_borrow_data()?;
    check_page(&data, car, index)?;
    std::cell::Ref::filter_map(data, |d| {
        bytemuck::try_from_bytes::<SeatPage>(d.get(DISC..SeatPage::SPACE)?).ok()
    })
    .map_err(|_| error!(TesoroError::InvalidAccount))
}

/// Seat page `index` of `car` among `infos`, found by its contents: only core creates pages, at
/// their PDA, so a core-owned page naming the car and index is that page (no bump search).
fn find_page<'a>(
    infos: &'a [AccountInfo],
    car: &Pubkey,
    index: u8,
) -> Result<std::cell::Ref<'a, SeatPage>> {
    infos
        .iter()
        .filter(|i| i.owner == &crate::ID && i.data_len() == SeatPage::SPACE)
        .find_map(|i| page_ref(i, car, index).ok())
        .ok_or_else(|| error!(TesoroError::MissingAccount))
}

/// What is known about the Game's program compared with the build the car opened under;
/// `game_program` must be the car's Game.
fn car_build(
    car: &ManySeatMatch,
    game_record: &GameRecord,
    game_program: &AccountInfo,
    program_data: &AccountInfo,
) -> Result<Build> {
    require_keys_eq!(
        game_program.key(),
        Pubkey::new_from_array(car.inner.game),
        TesoroError::InvalidAccount
    );
    build_since(
        game_record,
        car.inner.deploy_slot(),
        car.listing_epoch(),
        game_program,
        program_data,
    )
}

/// The accounts that create a car's receipt.
struct ReceiptAccounts<'a, 'info> {
    receipt: &'a AccountInfo<'info>,
    payer: &'a AccountInfo<'info>,
    system: &'a AccountInfo<'info>,
}

/// Creates the car's receipt at the bump the car stored when it opened (no bump search, so the
/// result costs the same whatever the bump) and returns the event that reports how the car ended.
fn close_out(
    to: ReceiptAccounts,
    (car_key, receipt_bump): (Pubkey, u8),
    record: &ManySeatRecord,
    (kind, ts): (RunKind, i64),
    tournament: u64,
    places: Vec<PlacedSeat>,
) -> Result<ManySeatSettled> {
    let bump = [receipt_bump];
    let seeds: &[&[u8]] = &[V2, RECEIPT_SEED, car_key.as_ref(), &bump];
    let address = Pubkey::create_program_address(seeds, &crate::ID)
        .map_err(|_| error!(TesoroError::InvalidAccount))?;
    require_keys_eq!(to.receipt.key(), address, TesoroError::InvalidAccount);
    require!(to.receipt.is_writable, TesoroError::NotWritable);
    create_pda(
        to.payer,
        to.receipt,
        to.system,
        SettlementReceipt::SPACE,
        seeds,
    )?;
    let receipt = SettlementReceipt {
        bump: receipt_bump,
        match_key: car_key,
        payer: to.payer.key(),
        receipt: Receipt {
            id: record.id(),
            kind,
            at: ts,
        },
    };
    receipt.try_serialize(&mut &mut to.receipt.try_borrow_mut_data()?[..])?;
    Ok(ManySeatSettled {
        car: car_key,
        opener: Pubkey::new_from_array(record.opener),
        n: record.id().n,
        game: Pubkey::new_from_array(record.game),
        entry: record.entry(),
        aboard: record.aboard,
        kind: kind.code(),
        tournament,
        places,
        ts,
    })
}

/// Whether the car at `info` is finished: Closed, or its account already gone. Gone is "owned by
/// the system program, no data": a page or mark names only a car this program created, such an
/// account leaves this program only by `close_many_seat_match` (which needs Closed), and its
/// address is never a car again. Lamports at the address say nothing, since anyone can send some.
fn car_finished(info: &AccountInfo) -> Result<bool> {
    if info.owner == &system_program::ID && info.data_is_empty() {
        return Ok(true);
    }
    require_keys_eq!(*info.owner, crate::ID, TesoroError::InvalidAccount);
    let data = info.try_borrow_data()?;
    let car = body_of(&data, ManySeatMatch::SPACE, ManySeatMatch::DISCRIMINATOR)
        .and_then(|body| bytemuck::try_from_bytes::<ManySeatMatch>(body).ok())
        .ok_or(TesoroError::InvalidAccount)?;
    Ok(car.inner.stage() == crate::ledger::many_seat::ManyStage::Closed)
}

/// Returns an account's rent to `to` and hands it back to the system program.
fn close_to(info: &AccountInfo, to: &AccountInfo) -> Result<()> {
    crate::util::move_lamports(info, to, info.lamports())?;
    info.assign(&system_program::ID);
    info.resize(0).map_err(Into::into)
}

// ---------------------------------------------------------------------------------------------
// Open, join, step off, depart
// ---------------------------------------------------------------------------------------------

/// The Game opens an empty car for `entry` with its seat bounds; the opener's wallet signs, and its
/// Account names the car (`n` is its `next_match`). The opener boards with
/// `join_many_seat_match` like anyone else. A car is a public Match: the Game must be listed at its
/// approved build and a Tournament opened.
#[derive(Accounts)]
#[instruction(entry: u64, n: u64)]
pub struct OpenManySeatMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub opener_authority: Signer<'info>,
    pub game_authority: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [V2, GAME_SEED, game_program.key().as_ref()], bump = game_record.bump)]
    pub game_record: Box<Account<'info, GameRecord>>,
    /// CHECK: the Game program; its loader state is read by `listing`.
    pub game_program: UncheckedAccount<'info>,
    /// CHECK: the program's ProgramData; `listing` derives and checks it.
    pub program_data: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [V2, ACCOUNT_SEED, opener_authority.key().as_ref()],
        bump = opener_account.bump
    )]
    pub opener_account: Box<Account<'info, TesoroAccount>>,
    #[account(
        init,
        payer = payer,
        space = ManySeatMatch::SPACE,
        seeds = [V2, MATCH_SEED, opener_account.key().as_ref(), &n.to_le_bytes()],
        bump
    )]
    pub match_state: AccountLoader<'info, ManySeatMatch>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn open_many_seat_match(
    ctx: Context<OpenManySeatMatch>,
    entry: u64,
    n: u64,
    min_seats: u8,
    max_seats: u8,
    asset: u8,
) -> Result<()> {
    let a = &ctx.accounts;
    require_keys_eq!(
        a.game_authority.key(),
        a.game_record.settle_authority,
        TesoroError::Unauthorized
    );
    require!(
        n == a.opener_account.next_match,
        TesoroError::InvalidAccount
    );
    let (listed, slot) = listing(
        &a.game_record,
        &a.game_program.to_account_info(),
        &a.program_data.to_account_info(),
    )?;
    require_listed(&a.game_record, listed, slot)?;
    require!(a.config.latest_tournament > 0, TesoroError::NoTournament);
    let deploy_slot = recorded_slot(&a.game_record, slot)?;
    let ts = now()?;
    let opener = a.opener_account.key();
    let inner = ManySeatRecord::open(
        crate::ledger::lifecycle::MatchId {
            opener: opener.to_bytes(),
            n,
        },
        (
            a.game_program.key().to_bytes(),
            a.game_record.settle_authority.to_bytes(),
            deploy_slot,
        ),
        entry,
        asset,
        (min_seats, max_seats),
        ts,
    )
    .map_err(seat_err)?;
    let (epoch, payer, game) = (
        a.game_record.listing_epoch,
        a.payer.key(),
        a.game_program.key(),
    );
    let account = &mut ctx.accounts.opener_account;
    account.next_match = n.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?;
    let mut car = ctx.accounts.match_state.load_init()?;
    car.bump = ctx.bumps.match_state;
    car.rules_version = RULES_VERSION.to_le_bytes();
    car.listing_epoch = epoch.to_le_bytes();
    car.payer = payer.to_bytes();
    car.receipt_bump = settlement_receipt_pda(&ctx.accounts.match_state.key()).1;
    car.inner = inner;
    emit!(ManySeatOpened {
        car: ctx.accounts.match_state.key(),
        opener,
        n,
        game,
        entry,
        min_seats,
        max_seats,
    });
    Ok(())
}

/// Takes the lowest free seat of `page` (created when it is the car's next page) at the car's
/// entry, which the Player passes as the terms they accept. The wallet signs; `seat_signer` is the
/// seat key that plays the seat (the wallet passes itself when it wants none).
#[event_cpi]
#[derive(Accounts)]
#[instruction(page: u8)]
pub struct JoinManySeatMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub player_authority: Signer<'info>,
    pub seat_signer: Signer<'info>,
    #[account(seeds = [V2, GAME_SEED, game_program.key().as_ref()], bump = game_record.bump)]
    pub game_record: Box<Account<'info, GameRecord>>,
    /// CHECK: the car's Game program (checked against the car); its loader state is read.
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
    #[account(mut)]
    pub match_state: AccountLoader<'info, ManySeatMatch>,
    /// CHECK: the seat page at its PDA; created here when it is the car's next page.
    #[account(
        mut,
        seeds = [V2, SEAT_PAGE_SEED, match_state.key().as_ref(), &[page]],
        bump
    )]
    pub seat_page: UncheckedAccount<'info>,
    #[account(
        init,
        payer = payer,
        space = SeatMark::SPACE,
        seeds = [V2, SEAT_SEED, match_state.key().as_ref(), player_account.key().as_ref()],
        bump
    )]
    pub seat_mark: Box<Account<'info, SeatMark>>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn join_many_seat_match(
    ctx: Context<JoinManySeatMatch>,
    page: u8,
    entry: u64,
) -> Result<()> {
    let ts = now()?;
    let car_key = ctx.accounts.match_state.key();
    let mut car = ctx.accounts.match_state.load_mut()?;
    let a = &ctx.accounts;
    let game_program = a.game_program.to_account_info();
    let program_data = a.program_data.to_account_info();
    require_same_build(car_build(
        &car,
        &a.game_record,
        &game_program,
        &program_data,
    )?)?;
    require!(
        listing(&a.game_record, &game_program, &program_data)?.0,
        TesoroError::PublicNeedsListing
    );
    require!(entry == car.inner.entry(), TesoroError::TermsMismatch);
    car.inner.take_seat(ts).map_err(seat_err)?;
    require!(
        page <= car.inner.pages && car.inner.page_slots(page) > 0,
        TesoroError::InvalidAccount
    );
    if page == car.inner.pages {
        create_pda(
            &a.payer.to_account_info(),
            &a.seat_page.to_account_info(),
            &a.system_program.to_account_info(),
            SeatPage::SPACE,
            &[
                V2,
                SEAT_PAGE_SEED,
                car_key.as_ref(),
                &[page],
                &[ctx.bumps.seat_page],
            ],
        )?;
        let info = a.seat_page.to_account_info();
        let mut data = info.try_borrow_mut_data()?;
        let (disc, body) = data
            .split_at_mut_checked(DISC)
            .ok_or(TesoroError::InvalidAccount)?;
        disc.copy_from_slice(SeatPage::DISCRIMINATOR);
        let fresh = bytemuck::try_from_bytes_mut::<SeatPage>(body)
            .map_err(|_| TesoroError::InvalidAccount)?;
        fresh.match_key = car_key.to_bytes();
        fresh.payer = a.payer.key().to_bytes();
        fresh.bump = ctx.bumps.seat_page;
        fresh.index = page;
        car.inner.pages = car
            .inner
            .pages
            .checked_add(1)
            .ok_or(ProgramError::ArithmeticOverflow)?;
    }
    let slots = car.inner.page_slots(page);
    let page_info = a.seat_page.to_account_info();
    let mut seats = page_mut(&page_info, &car_key, page)?;
    let slot = seats
        .seats
        .iter()
        .take(slots)
        .position(|s| s.state() == SeatState::Empty)
        .ok_or(TesoroError::CarFull)?;
    let seat = seat_index(page, slot).ok_or(ProgramError::ArithmeticOverflow)?;
    let (player, signer, payer) = (a.player_account.key(), a.seat_signer.key(), a.payer.key());
    let protections = a.protections.to_account_info();
    let limit_from = debit_entry(&mut ctx.accounts.player_account, &protections, entry)?;
    seats.seats.get_mut(slot).ok_or(TesoroError::CarFull)?.fill(
        player.to_bytes(),
        signer.to_bytes(),
        limit_from,
    );
    drop(seats);
    drop(car);
    let mark = &mut ctx.accounts.seat_mark;
    mark.bump = ctx.bumps.seat_mark;
    mark.match_key = car_key;
    mark.account = player;
    mark.seat = seat;
    mark.payer = payer;
    emit_cpi!(SeatTaken {
        car: car_key,
        seat,
        player,
        signer,
    });
    Ok(())
}

/// Steps the Player off seat `seat` before departure: the entry comes back at once, the Entry
/// Limit count is released, the seat is free and the mark closes. Signed by the seat's wallet or
/// its seat key; by anyone while the Player is on a Break or Self-Excluded, who must not ride.
#[event_cpi]
#[derive(Accounts)]
#[instruction(seat: u8)]
pub struct StepOffManySeatMatch<'info> {
    pub caller: Signer<'info>,
    #[account(mut)]
    pub match_state: AccountLoader<'info, ManySeatMatch>,
    /// CHECK: the seat's page, at its PDA; checked when read.
    #[account(
        mut,
        seeds = [
            V2,
            SEAT_PAGE_SEED,
            match_state.key().as_ref(),
            &[page_of(seat)]
        ],
        bump
    )]
    pub seat_page: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [V2, ACCOUNT_SEED, player_account.authority.as_ref()],
        bump = player_account.bump
    )]
    pub player_account: Box<Account<'info, TesoroAccount>>,
    /// CHECK: the Account's Protections address; empty when none is set.
    #[account(mut, seeds = [V2, PROTECTIONS_SEED, player_account.key().as_ref()], bump)]
    pub protections: UncheckedAccount<'info>,
    #[account(
        mut,
        close = mark_payer,
        seeds = [V2, SEAT_SEED, match_state.key().as_ref(), player_account.key().as_ref()],
        bump = seat_mark.bump,
        constraint = seat_mark.seat == seat @ TesoroError::NotSeated
    )]
    pub seat_mark: Box<Account<'info, SeatMark>>,
    /// CHECK: receives the mark's rent; must be who paid it.
    #[account(mut, address = seat_mark.payer)]
    pub mark_payer: UncheckedAccount<'info>,
}

pub(crate) fn step_off_many_seat_match(ctx: Context<StepOffManySeatMatch>, seat: u8) -> Result<()> {
    let car_key = ctx.accounts.match_state.key();
    let mut car = ctx.accounts.match_state.load_mut()?;
    let a = &ctx.accounts;
    let player = a.player_account.key();
    let page_info = a.seat_page.to_account_info();
    let mut page = page_mut(&page_info, &car_key, page_of(seat))?;
    let s = page
        .seats
        .get_mut(slot_of(seat))
        .ok_or(TesoroError::NotSeated)?;
    require!(
        s.state() == SeatState::Seated && s.player() == player.to_bytes(),
        TesoroError::NotSeated
    );
    let caller = a.caller.key();
    require!(
        acts_for(&player, &caller, &Pubkey::new_from_array(s.signer()))
            || is_away(&a.protections.to_account_info())?,
        TesoroError::Unauthorized
    );
    car.inner.leave_seat().map_err(seat_err)?;
    let (entry, limit_from) = (car.inner.entry(), s.limit_from());
    s.clear();
    drop(page);
    drop(car);
    release_entry(
        &[ctx.accounts.protections.to_account_info()],
        &player,
        entry,
        limit_from,
    )?;
    let account = &mut ctx.accounts.player_account;
    account.gemas = account
        .gemas
        .checked_add(entry)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    emit_cpi!(SeatSteppedOff {
        car: car_key,
        seat,
        player,
        gemas: entry,
    });
    Ok(())
}

/// The Game ends boarding. The seats aboard are the ride; the Tournament current now is stored.
#[derive(Accounts)]
pub struct DepartManySeatMatch<'info> {
    pub game_authority: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [V2, GAME_SEED, game_program.key().as_ref()], bump = game_record.bump)]
    pub game_record: Box<Account<'info, GameRecord>>,
    /// CHECK: the car's Game program (checked against the car).
    pub game_program: UncheckedAccount<'info>,
    /// CHECK: the program's ProgramData; derived and checked when read.
    pub program_data: UncheckedAccount<'info>,
    #[account(mut)]
    pub match_state: AccountLoader<'info, ManySeatMatch>,
}

pub(crate) fn depart_many_seat_match(ctx: Context<DepartManySeatMatch>) -> Result<()> {
    let a = &ctx.accounts;
    let mut car = a.match_state.load_mut()?;
    let build = car_build(
        &car,
        &a.game_record,
        &a.game_program.to_account_info(),
        &a.program_data.to_account_info(),
    )?;
    let tournament = a.config.latest_tournament;
    car.inner
        .depart(
            now()?,
            &a.game_authority.key().to_bytes(),
            build,
            tournament,
        )
        .map_err(seat_err)?;
    emit!(ManySeatDeparted {
        car: a.match_state.key(),
        aboard: car.inner.aboard,
        tournament,
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Result and refunds
// ---------------------------------------------------------------------------------------------

/// The Game's result for a departed car, signed by its settle authority (by CPI). Remaining
/// accounts for `Placed`: the placed seats' pages, the Tournament stored at departure (and, after
/// its seal grace, the latest one), and each placed Player's TXP record and shard.
#[event_cpi]
#[derive(Accounts)]
pub struct SettleManySeatMatch<'info> {
    pub game_authority: Signer<'info>,
    /// Pays the receipt and any TXP record (and shard) created.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [V2, GAME_SEED, game_program.key().as_ref()], bump = game_record.bump)]
    pub game_record: Box<Account<'info, GameRecord>>,
    /// CHECK: the car's Game program (checked against the car).
    pub game_program: UncheckedAccount<'info>,
    /// CHECK: the program's ProgramData; derived and checked when read.
    pub program_data: UncheckedAccount<'info>,
    #[account(mut)]
    pub match_state: AccountLoader<'info, ManySeatMatch>,
    /// CHECK: created here at `["v2", "settled", match_state]` with the car's stored bump.
    #[account(mut)]
    pub receipt: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn settle_many_seat_match<'info>(
    ctx: Context<'_, '_, 'info, 'info, SettleManySeatMatch<'info>>,
    result: ManySeatResult,
) -> Result<()> {
    let ts = now()?;
    let car_key = ctx.accounts.match_state.key();
    let a = &ctx.accounts;
    let mut car = a.match_state.load_mut()?;
    require_keys_eq!(
        a.game_authority.key(),
        Pubkey::new_from_array(car.inner.settle_authority),
        TesoroError::Unauthorized
    );
    let build = car_build(
        &car,
        &a.game_record,
        &a.game_program.to_account_info(),
        &a.program_data.to_account_info(),
    )?;
    let mut places = Vec::new();
    let mut tournament = 0;
    let kind = match result {
        ManySeatResult::Refund => car.inner.refund_by_result(build, ts).map_err(seat_err)?,
        ManySeatResult::Placed { seats } => {
            let txp = car.inner.place(&seats, build, ts).map_err(seat_err)?;
            let payer = a.payer.to_account_info();
            let system = a.system_program.to_account_info();
            for (seat, txp) in seats.iter().zip(txp) {
                let player = {
                    let p = find_page(ctx.remaining_accounts, &car_key, page_of(*seat))?;
                    let s = p.seats.get(slot_of(*seat)).ok_or(TesoroError::BadResult)?;
                    require!(s.state() == SeatState::Seated, TesoroError::BadResult);
                    Pubkey::new_from_array(s.player())
                };
                tournament = credit_txp(
                    ctx.remaining_accounts,
                    &payer,
                    &system,
                    &a.config,
                    car.inner.tournament(),
                    &player,
                    txp,
                )?;
                places.push(PlacedSeat {
                    seat: *seat,
                    player,
                    txp,
                });
            }
            RunKind::Placed
        }
    };
    let (record, receipt_bump) = (car.inner, car.receipt_bump);
    drop(car);
    let a = &ctx.accounts;
    let event = close_out(
        ReceiptAccounts {
            receipt: &a.receipt.to_account_info(),
            payer: &a.payer.to_account_info(),
            system: &a.system_program.to_account_info(),
        },
        (car_key, receipt_bump),
        &record,
        (kind, ts),
        tournament,
        places,
    )?;
    emit_cpi!(event);
    Ok(())
}

/// A refund of the whole car. The Game (its settle authority) may refund before its result;
/// anyone may refund a Boarding car once boarding has ended, a Departed one from `refund_after`,
/// and any car at once when the Game's build changed. The seats are then paid back page by page.
#[event_cpi]
#[derive(Accounts)]
pub struct RefundManySeatMatch<'info> {
    pub caller: Signer<'info>,
    /// Pays the receipt's rent.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [V2, GAME_SEED, game_program.key().as_ref()], bump = game_record.bump)]
    pub game_record: Box<Account<'info, GameRecord>>,
    /// CHECK: the car's Game program (checked against the car).
    pub game_program: UncheckedAccount<'info>,
    /// CHECK: the program's ProgramData; derived and checked when read.
    pub program_data: UncheckedAccount<'info>,
    #[account(mut)]
    pub match_state: AccountLoader<'info, ManySeatMatch>,
    /// CHECK: created here at `["v2", "settled", match_state]` with the car's stored bump.
    #[account(mut)]
    pub receipt: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn refund_many_seat_match(ctx: Context<RefundManySeatMatch>) -> Result<()> {
    let ts = now()?;
    let car_key = ctx.accounts.match_state.key();
    let a = &ctx.accounts;
    let mut car = a.match_state.load_mut()?;
    let build = car_build(
        &car,
        &a.game_record,
        &a.game_program.to_account_info(),
        &a.program_data.to_account_info(),
    )?;
    let by = if a.caller.key() == Pubkey::new_from_array(car.inner.settle_authority) {
        CarRefundBy::Game
    } else {
        CarRefundBy::Anyone
    };
    let kind = car.inner.refund(by, build, ts).map_err(seat_err)?;
    let (record, receipt_bump) = (car.inner, car.receipt_bump);
    drop(car);
    let a = &ctx.accounts;
    let event = close_out(
        ReceiptAccounts {
            receipt: &a.receipt.to_account_info(),
            payer: &a.payer.to_account_info(),
            system: &a.system_program.to_account_info(),
        },
        (car_key, receipt_bump),
        &record,
        (kind, ts),
        0,
        Vec::new(),
    )?;
    emit_cpi!(event);
    Ok(())
}

/// Anyone: pays back every taken seat of `page` of a refunding car. Remaining accounts: the
/// seats' Accounts and, for seats whose entry counted against an Entry Limit, their Protections.
#[event_cpi]
#[derive(Accounts)]
#[instruction(page: u8)]
pub struct RefundManySeatPage<'info> {
    pub caller: Signer<'info>,
    #[account(mut)]
    pub match_state: AccountLoader<'info, ManySeatMatch>,
    /// CHECK: the page at its PDA; checked when read.
    #[account(
        mut,
        seeds = [V2, SEAT_PAGE_SEED, match_state.key().as_ref(), &[page]],
        bump
    )]
    pub seat_page: UncheckedAccount<'info>,
}

pub(crate) fn refund_many_seat_page<'info>(
    ctx: Context<'_, '_, 'info, 'info, RefundManySeatPage<'info>>,
    page: u8,
) -> Result<()> {
    let car_key = ctx.accounts.match_state.key();
    let mut car = ctx.accounts.match_state.load_mut()?;
    let entry = car.inner.entry();
    let releases = car.inner.kind().is_some_and(RunKind::releases_entry);
    let page_info = ctx.accounts.seat_page.to_account_info();
    let mut seats = page_mut(&page_info, &car_key, page)?;
    let mut paid = Vec::new();
    for (slot, s) in seats.seats.iter_mut().enumerate() {
        if s.state() != SeatState::Seated {
            continue;
        }
        car.inner.seat_refunded().map_err(seat_err)?;
        let player = Pubkey::new_from_array(s.player());
        let info = find(ctx.remaining_accounts, &player)?;
        let mut account = load::<TesoroAccount>(info)?;
        account.gemas = account
            .gemas
            .checked_add(entry)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        store(info, &account)?;
        if releases {
            release_entry(ctx.remaining_accounts, &player, entry, s.limit_from())?;
        }
        s.mark_refunded();
        paid.push((
            seat_index(page, slot).ok_or(ProgramError::ArithmeticOverflow)?,
            player,
        ));
    }
    require!(!paid.is_empty(), TesoroError::NothingToRefund);
    drop(seats);
    drop(car);
    for (seat, player) in paid {
        emit_cpi!(SeatRefunded {
            car: car_key,
            seat,
            player,
            gemas: entry,
        });
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Closing
// ---------------------------------------------------------------------------------------------

/// Anyone: closes a finished car's account; its rent goes back to whoever paid it.
#[derive(Accounts)]
pub struct CloseManySeatMatch<'info> {
    pub caller: Signer<'info>,
    #[account(mut, close = payer)]
    pub match_state: AccountLoader<'info, ManySeatMatch>,
    /// CHECK: receives the rent; checked to be the car's payer.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

pub(crate) fn close_many_seat_match(ctx: Context<CloseManySeatMatch>) -> Result<()> {
    let car = ctx.accounts.match_state.load()?;
    require!(
        car.inner.stage() == crate::ledger::many_seat::ManyStage::Closed,
        TesoroError::CarNotFinished
    );
    require_keys_eq!(
        ctx.accounts.payer.key(),
        Pubkey::new_from_array(car.payer),
        TesoroError::InvalidAccount
    );
    Ok(())
}

/// Anyone: closes a seat page of a finished car (Closed, or already gone); the rent goes back to
/// whoever paid it.
#[derive(Accounts)]
pub struct CloseSeatPage<'info> {
    pub caller: Signer<'info>,
    /// CHECK: the page's car; finished or gone (`car_finished`).
    pub car: UncheckedAccount<'info>,
    /// CHECK: a seat page of `car`; checked when read.
    #[account(mut)]
    pub seat_page: UncheckedAccount<'info>,
    /// CHECK: receives the rent; checked to be the page's payer.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

pub(crate) fn close_seat_page(ctx: Context<CloseSeatPage>, page: u8) -> Result<()> {
    let car_key = ctx.accounts.car.key();
    let info = ctx.accounts.seat_page.to_account_info();
    let payer = {
        let p = page_ref(&info, &car_key, page)?;
        Pubkey::new_from_array(p.payer)
    };
    require_keys_eq!(ctx.accounts.payer.key(), payer, TesoroError::InvalidAccount);
    require!(
        car_finished(&ctx.accounts.car.to_account_info())?,
        TesoroError::CarNotFinished
    );
    close_to(&info, &ctx.accounts.payer.to_account_info())
}

/// Anyone: closes a seat mark of a finished car (Closed, or already gone); the rent goes back to
/// whoever paid it.
#[derive(Accounts)]
pub struct CloseSeatMark<'info> {
    pub caller: Signer<'info>,
    /// CHECK: the mark's car; finished or gone (`car_finished`).
    #[account(address = seat_mark.match_key)]
    pub car: UncheckedAccount<'info>,
    #[account(
        mut,
        close = payer,
        seeds = [V2, SEAT_SEED, seat_mark.match_key.as_ref(), seat_mark.account.as_ref()],
        bump = seat_mark.bump
    )]
    pub seat_mark: Box<Account<'info, SeatMark>>,
    /// CHECK: receives the rent; must be who paid it.
    #[account(mut, address = seat_mark.payer)]
    pub payer: UncheckedAccount<'info>,
}

pub(crate) fn close_seat_mark(ctx: Context<CloseSeatMark>) -> Result<()> {
    require!(
        car_finished(&ctx.accounts.car.to_account_info())?,
        TesoroError::CarNotFinished
    );
    Ok(())
}
