//! The Tournament draw (spec "The Tournament lifecycle"): sealing lays every TXP record end to end,
//! the admin may exclude a cheating Account during review, one VRF answer picks a point per prize,
//! big prizes resolve in order and are claimed after the ID check, small prizes are pushed to the
//! winners' wallets, and everything unpaid goes to the Rollover. Every step but `exclude` and
//! `void_big` is open to anyone, and each is safe to repeat after a restart.

use crate::error::TesoroError;
use crate::instructions::money::{authority_seeds, send};
use crate::orao;
use crate::state::*;
use crate::util::now;
use anchor_lang::prelude::*;
use anchor_lang::solana_program::hash::{hash, hashv};
use anchor_lang::solana_program::instruction::Instruction;
use anchor_spl::token::{self, CloseAccount, Token, TokenAccount};
use ephemeral_rollups_sdk::anchor::{vrf, vrf_callback};
use ephemeral_rollups_sdk::vrf::consts::{DEFAULT_QUEUE, VRF_PROGRAM_ID};
use ephemeral_rollups_sdk::vrf::instructions::{
    create_request_scoped_randomness_ix, RequestRandomnessParams,
};
use ephemeral_rollups_sdk::vrf::types::SerializableAccountMeta;
use tournament_rules::draw::{
    draw_window, drawn_point, drawn_point_preimage, record_preimage, DrawWindow, Provider,
};
use tournament_rules::plan::{frozen_prize_money, prize_plan, Prize};

fn overflow() -> Error {
    ProgramError::ArithmeticOverflow.into()
}

/// Sends `amount` from a token account the authority PDA owns (the Pool) to `to`.
fn pay_from_authority<'info>(
    token_program: &Program<'info, Token>,
    from: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    authority_bump: u8,
    amount: u64,
) -> Result<()> {
    let seeds = authority_seeds(&authority_bump);
    send(
        &token_program.to_account_info(),
        from,
        to,
        authority,
        &[&seeds],
        amount,
    )
}

/// Where prize number `number` lands on the Tournament's TXP line (attempt 0: every prize is
/// drawn once).
fn drawn(t: &Tournament, number: u32) -> Result<u64> {
    let pre = drawn_point_preimage(&crate::ID.to_bytes(), t.n, &t.randomness, number, 0);
    drawn_point(&hash(&pre).to_bytes(), t.total_txp).ok_or_else(overflow)
}

fn require_stage(t: &Tournament, stage: TournamentStage) -> Result<()> {
    require!(t.stage == stage, TesoroError::WrongTournamentStage);
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Sealing

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct Seal<'info> {
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
}

/// Anyone, from `end + seal_grace_secs`: lays the TXP records passed as remaining accounts end to
/// end, each starting where the last one ended. Each record's shard must be passed too (writable).
/// Records already sealed are skipped, so batches may overlap.
pub(crate) fn seal<'info>(ctx: Context<'_, '_, 'info, 'info, Seal<'info>>, n: u64) -> Result<()> {
    let t = &mut ctx.accounts.tournament;
    require_stage(t, TournamentStage::Running)?;
    require!(now()? >= t.seal_from(), TesoroError::SealNotStarted);
    let n_le = n.to_le_bytes();

    // Each account once: a second copy would be sealed twice, or written back stale.
    let infos = ctx.remaining_accounts;
    for (i, info) in infos.iter().enumerate() {
        require!(
            infos.iter().take(i).all(|other| other.key != info.key),
            TesoroError::DuplicateAccount
        );
    }
    let mut shards: Vec<(&AccountInfo<'info>, TxpShard)> = Vec::new();
    let mut records: Vec<(&AccountInfo<'info>, TxpRecord)> = Vec::new();
    for info in infos {
        require_keys_eq!(*info.owner, crate::ID, TesoroError::InvalidAccount);
        let data = info.try_borrow_data()?;
        if data.starts_with(TxpShard::DISCRIMINATOR) {
            let shard = TxpShard::try_deserialize(&mut &data[..])?;
            let key = Pubkey::create_program_address(
                &[V2, SHARD_SEED, &n_le, &[shard.index], &[shard.bump]],
                &crate::ID,
            )
            .map_err(|_| error!(TesoroError::WrongRecord))?;
            require!(key == *info.key && shard.n == n, TesoroError::WrongRecord);
            shards.push((info, shard));
        } else {
            let record = TxpRecord::try_deserialize(&mut &data[..])?;
            let key = Pubkey::create_program_address(
                &[V2, TXP_SEED, &n_le, record.account.as_ref(), &[record.bump]],
                &crate::ID,
            )
            .map_err(|_| error!(TesoroError::WrongRecord))?;
            require!(key == *info.key && record.n == n, TesoroError::WrongRecord);
            records.push((info, record));
        }
    }

    let mut cursor = t.seal_cursor;
    for (info, record) in records.iter_mut() {
        if record.sealed {
            continue;
        }
        let k = crate::ledger::shard_of(&record.account.to_bytes());
        let (_, shard) = shards
            .iter_mut()
            .find(|(_, s)| s.index == k)
            .ok_or_else(|| error!(TesoroError::MissingAccount))?;
        record.sealed_start = cursor;
        t.records_digest = hash(&record_preimage(
            &t.records_digest,
            &record.account.to_bytes(),
            cursor,
            record.txp,
        ))
        .to_bytes();
        record.sealed = true;
        cursor = cursor.checked_add(record.txp).ok_or_else(overflow)?;
        shard.sealed = shard.sealed.checked_add(1).ok_or_else(overflow)?;
        store(info, record)?;
    }
    for (info, shard) in &shards {
        store(info, shard)?;
    }
    t.seal_cursor = cursor;
    Ok(())
}

fn store<T: AccountSerialize>(info: &AccountInfo, value: &T) -> Result<()> {
    require!(info.is_writable, TesoroError::NotWritable);
    let mut data = info.try_borrow_mut_data()?;
    value.try_serialize(&mut &mut data[..])
}

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct FinishSeal<'info> {
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
}

/// Anyone: ends sealing once every record is laid. The 16 shard addresses come as remaining
/// accounts in order (a shard never created counts as no records); each must have sealed as many
/// records as it created, and their TXP must add up to the line's length, which becomes the total.
pub(crate) fn finish_seal(ctx: Context<FinishSeal>, n: u64) -> Result<()> {
    let t = &mut ctx.accounts.tournament;
    require_stage(t, TournamentStage::Running)?;
    let ts = now()?;
    require!(ts >= t.seal_from(), TesoroError::SealNotStarted);
    let infos = ctx.remaining_accounts;
    require!(
        infos.len() == usize::from(crate::ledger::TXP_SHARDS),
        TesoroError::MissingAccount
    );
    let mut total: u64 = 0;
    for (k, info) in (0..crate::ledger::TXP_SHARDS).zip(infos) {
        require_keys_eq!(*info.key, shard_pda(n, k).0, TesoroError::WrongRecord);
        if info.owner != &crate::ID {
            // Never created (anyone may send lamports to the address, but only this program can
            // give it data).
            require!(info.data_is_empty(), TesoroError::WrongRecord);
            continue;
        }
        let shard = TxpShard::try_deserialize(&mut &info.try_borrow_data()?[..])?;
        require!(shard.sealed == shard.records, TesoroError::SealIncomplete);
        total = total.checked_add(shard.total_txp).ok_or_else(overflow)?;
    }
    require!(total == t.seal_cursor, TesoroError::SealIncomplete);
    t.total_txp = total;
    t.sealed_at = ts;
    t.stage = TournamentStage::Sealed;
    emit!(TournamentSealed {
        n,
        total_txp: total,
        records_digest: t.records_digest,
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Review

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct Exclude<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump, has_one = admin @ TesoroError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        mut,
        seeds = [V2, TXP_SEED, &n.to_le_bytes(), record.account.as_ref()],
        bump = record.bump
    )]
    pub record: Box<Account<'info, TxpRecord>>,
}

/// Admin, during review: excludes a cheating Account. Its TXP stays on the line, so nobody else's
/// range moves; any prize that lands on it goes to the Rollover.
pub(crate) fn exclude(ctx: Context<Exclude>, n: u64) -> Result<()> {
    let t = &ctx.accounts.tournament;
    require_stage(t, TournamentStage::Sealed)?;
    require!(now()? < t.review_until(), TesoroError::ReviewOver);
    let record = &mut ctx.accounts.record;
    record.excluded = true;
    emit!(RecordExcluded {
        n,
        account: record.account
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// The draw
//
// `request_draw` freezes the prize money and starts the clock; nothing is asked yet. From then on
// the answer windows of `tournament_rules::draw::draw_window` decide who may be asked: MagicBlock
// in its first hour, then (with the ORAO backup) ORAO and MagicBlock in turn. One request per
// window; only the latest request's answer counts (spec ticket 08, `backup-vrf-design.md`).

/// A MagicBlock request is made only while this much of its window is left.
pub const MAGICBLOCK_ASK_MARGIN_SECS: i64 = 30;

/// The current window, if it is `provider`'s, with its end as a unix time.
fn current_window(t: &Tournament, ts: i64, provider: Provider) -> Result<(DrawWindow, i64)> {
    require_stage(t, TournamentStage::Drawing)?;
    let elapsed = ts.checked_sub(t.draw_from).ok_or_else(overflow)?;
    let w = draw_window(elapsed, t.backup_vrf == BackupVrf::Orao).ok_or_else(overflow)?;
    let end = t.draw_from.checked_add(w.end).ok_or_else(overflow)?;
    require!(w.provider == provider, TesoroError::NotThisWindow);
    Ok((w, end))
}

/// Opens window `w`'s request, after checking nobody asked in it and that the latest request, if
/// an ORAO candidate, has not answered (`latest_orao` must then be exactly its account).
fn open_request(
    t: &mut Tournament,
    w: &DrawWindow,
    end: i64,
    asked: AskedFrom,
    latest_orao: Option<&UncheckedAccount>,
) -> Result<()> {
    require!(
        t.req_asked == AskedFrom::Nobody || t.req_window != w.index,
        TesoroError::AlreadyAsked
    );
    if t.req_asked == AskedFrom::Orao && t.req_pending {
        let info = latest_orao.ok_or_else(|| error!(TesoroError::WrongBackupAnswer))?;
        require_keys_eq!(info.key(), t.orao_request, TesoroError::WrongBackupAnswer);
        require!(
            orao::answer(info, &t.orao_seed).is_none(),
            TesoroError::BackupAnswered
        );
    }
    t.req_asked = asked;
    t.req_window = w.index;
    t.req_end = end;
    t.req_pending = true;
    emit!(DrawAsked {
        n: t.n,
        window: w.index,
        provider: asked,
    });
    Ok(())
}

/// The one answer of the latest request: the draw is done.
fn finish_draw(t: &mut Tournament, randomness: [u8; 32]) -> Result<()> {
    require!(
        t.stage == TournamentStage::Drawing && t.req_pending,
        TesoroError::StaleRequest
    );
    t.randomness = randomness;
    t.req_pending = false;
    t.drawn_at = now()?;
    t.stage = TournamentStage::Drawn;
    emit!(TournamentDrawn { n: t.n, randomness });
    Ok(())
}

/// After a provider's CPI: the payer lost at most `max_lamports` and is still a plain wallet.
fn check_payer(payer: &AccountInfo, before: u64, max_lamports: u64) -> Result<()> {
    let lost = before.saturating_sub(payer.lamports());
    require!(
        lost <= max_lamports
            && payer.owner == &anchor_lang::system_program::ID
            && payer.data_is_empty(),
        TesoroError::FeeTooHigh
    );
    Ok(())
}

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct RequestDraw<'info> {
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    /// Tournament `n − 1`; leave out for Tournament 1.
    #[account(
        seeds = [V2, TOURNAMENT_SEED, &n.saturating_sub(1).to_le_bytes()],
        bump = previous.bump
    )]
    pub previous: Option<Box<Account<'info, Tournament>>>,
    #[account(mut, seeds = [V2, POOL_SEED, &n.to_le_bytes()], bump = tournament.pool_bump)]
    pub pool: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.rollover)]
    pub rollover: Box<Account<'info, TokenAccount>>,
    /// CHECK: the authority PDA; owns the Pool and the Rollover.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Anyone, once review is over and Tournament `n − 1` has requested its own draw: freezes the
/// prize money (the Pool and the Rollover, at most the Payout cap), plans the prizes from the
/// rules snapshot, leaves exactly the promised prizes in the Pool (the rest to the Rollover, or
/// the shortfall from it) and starts the draw's clock. With nothing to pay, the Tournament is
/// rolled over at once. Asks nobody: a provider refusing requests cannot undo the freeze.
pub(crate) fn request_draw(ctx: Context<RequestDraw>, n: u64) -> Result<()> {
    let a = &ctx.accounts;
    let t = &a.tournament;
    require_stage(t, TournamentStage::Sealed)?;
    let ts = now()?;
    require!(ts >= t.review_until(), TesoroError::ReviewNotOver);
    if n > 1 {
        let previous = a
            .previous
            .as_ref()
            .ok_or_else(|| error!(TesoroError::MissingAccount))?;
        require!(
            previous.stage >= TournamentStage::Drawing,
            TesoroError::DrawOutOfOrder
        );
    }
    let (pool, rollover) = (a.pool.amount, a.rollover.amount);
    let frozen = frozen_prize_money(pool, rollover, t.total_txp, t.rules.max_payout_per_txp);
    let plan: PlanData = prize_plan(frozen, t.total_txp, &t.rules.prize_rules.rules())
        .map_err(|_| overflow())?
        .into();
    let promised = plan.promised().ok_or_else(overflow)?;

    let (from, to) = if promised > pool {
        (&a.rollover, &a.pool)
    } else {
        (&a.pool, &a.rollover)
    };
    let amount = promised.abs_diff(pool);
    if amount > 0 {
        pay_from_authority(
            &a.token_program,
            from.to_account_info(),
            to.to_account_info(),
            a.authority.to_account_info(),
            a.config.authority_bump,
            amount,
        )?;
    }

    let t = &mut ctx.accounts.tournament;
    t.frozen = frozen;
    t.plan = plan;
    t.stage = if promised == 0 {
        TournamentStage::RolledOver
    } else {
        t.draw_from = ts;
        t.req_asked = AskedFrom::Nobody;
        t.req_pending = false;
        TournamentStage::Drawing
    };
    emit!(DrawRequested {
        n,
        frozen,
        promised
    });
    Ok(())
}

/// The MagicBlock request for `nonce`: answered by `draw_callback` with `[tournament, marker]`.
fn magicblock_request(payer: Pubkey, queue: Pubkey, tournament: Pubkey, nonce: u64) -> Instruction {
    let marker = Tournament::request_marker(&tournament, nonce);
    let caller_seed = hashv(&[
        VRF_PROGRAM_ID.as_ref(),
        queue.as_ref(),
        tournament.as_ref(),
        &nonce.to_le_bytes(),
    ])
    .to_bytes();
    create_request_scoped_randomness_ix(RequestRandomnessParams {
        payer,
        oracle_queue: queue,
        callback_program_id: crate::ID,
        callback_discriminator: crate::instruction::DrawCallback::DISCRIMINATOR.to_vec(),
        caller_seed,
        accounts_metas: Some(vec![
            SerializableAccountMeta {
                pubkey: tournament,
                is_signer: false,
                is_writable: true,
            },
            SerializableAccountMeta {
                pubkey: marker,
                is_signer: false,
                is_writable: false,
            },
        ]),
        ..Default::default()
    })
}

#[vrf]
#[derive(Accounts)]
#[instruction(n: u64)]
pub struct AskMagicblock<'info> {
    /// Pays MagicBlock's fee.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    /// CHECK: the base-layer VRF queue, pinned.
    #[account(mut, address = DEFAULT_QUEUE)]
    pub oracle_queue: AccountInfo<'info>,
    /// CHECK: when the latest request is an ORAO candidate: exactly its account (it must not hold
    /// an answer). Checked in `open_request`.
    pub latest_orao: Option<UncheckedAccount<'info>>,
}

/// Anyone, in a MagicBlock window with at least `MAGICBLOCK_ASK_MARGIN_SECS` left, once per
/// window: asks MagicBlock under the window's number. The payer loses at most `max_lamports`.
pub(crate) fn ask_magicblock(
    ctx: Context<AskMagicblock>,
    _n: u64,
    max_lamports: u64,
) -> Result<()> {
    let ts = now()?;
    let t = &mut ctx.accounts.tournament;
    let (w, end) = current_window(t, ts, Provider::MagicBlock)?;
    require!(
        end.saturating_sub(ts) >= MAGICBLOCK_ASK_MARGIN_SECS,
        TesoroError::NotThisWindow
    );
    open_request(
        t,
        &w,
        end,
        AskedFrom::MagicBlock,
        ctx.accounts.latest_orao.as_ref(),
    )?;

    let payer = ctx.accounts.payer.to_account_info();
    let before = payer.lamports();
    let ix = magicblock_request(
        payer.key(),
        ctx.accounts.oracle_queue.key(),
        ctx.accounts.tournament.key(),
        w.index,
    );
    ctx.accounts.invoke_signed_vrf(&payer, &ix)?;
    check_payer(&payer, before, max_lamports)?;
    Ok(())
}

#[vrf_callback]
#[derive(Accounts)]
pub struct DrawCallback<'info> {
    #[account(
        mut,
        seeds = [V2, TOURNAMENT_SEED, &tournament.n.to_le_bytes()],
        bump = tournament.bump
    )]
    pub tournament: Box<Account<'info, Tournament>>,
    /// CHECK: names the request this answer is for: `["drawreq", tournament, window]` of the
    /// latest request. The account itself never exists.
    #[account(
        constraint = request.key() == Tournament::request_marker(&tournament.key(), tournament.req_window)
            @ TesoroError::StaleRequest
    )]
    pub request: UncheckedAccount<'info>,
}

/// The VRF program, signing with this program's scoped identity: the one answer to the latest
/// request, if it went to MagicBlock and its window has not ended.
pub(crate) fn draw_callback(ctx: Context<DrawCallback>, randomness: [u8; 32]) -> Result<()> {
    let t = &mut ctx.accounts.tournament;
    require!(
        t.req_asked == AskedFrom::MagicBlock,
        TesoroError::StaleRequest
    );
    require!(now()? < t.req_end, TesoroError::AnswerTooLate);
    finish_draw(t, randomness)
}

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct CommitOrao<'info> {
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    /// CHECK: the SlotHashes sysvar; its newest hash goes into the seed.
    #[account(address = anchor_lang::solana_program::sysvar::slot_hashes::ID)]
    pub slot_hashes: UncheckedAccount<'info>,
    /// CHECK: when the latest request is an ORAO candidate: exactly its account.
    pub latest_orao: Option<UncheckedAccount<'info>>,
}

/// Anyone, once per ORAO window: the window's request. Stores the seed (`"tesoro-draw-orao" ‖
/// tournament ‖ window ‖ newest slot hash`) and ORAO's request account for it as the latest
/// candidate: from now on ORAO's answer for that seed draws, whoever creates ORAO's request
/// (`ask_orao`).
pub(crate) fn commit_orao(ctx: Context<CommitOrao>, _n: u64) -> Result<()> {
    let ts = now()?;
    let tournament = ctx.accounts.tournament.key();
    let t = &mut ctx.accounts.tournament;
    require!(t.backup_vrf == BackupVrf::Orao, TesoroError::NoBackup);
    let (w, end) = current_window(t, ts, Provider::Orao)?;
    open_request(
        t,
        &w,
        end,
        AskedFrom::Orao,
        ctx.accounts.latest_orao.as_ref(),
    )?;

    let slot_hashes = ctx.accounts.slot_hashes.try_borrow_data()?;
    // `len: u64`, then `(slot: u64, hash: [u8; 32])` newest first.
    let newest = slot_hashes
        .get(16..48)
        .ok_or_else(|| error!(TesoroError::InvalidAccount))?;
    let seed = hashv(&[
        b"tesoro-draw-orao",
        tournament.as_ref(),
        &w.index.to_le_bytes(),
        newest,
    ])
    .to_bytes();
    t.orao_seed = seed;
    t.orao_request = orao::request_address(&seed);
    Ok(())
}

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct AskOrao<'info> {
    /// Pays ORAO's fee and its request account's rent (most of it comes back when ORAO answers).
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    /// CHECK: ORAO's network state, pinned; read for its SOL treasury.
    #[account(mut, address = orao::NETWORK_STATE)]
    pub network_state: UncheckedAccount<'info>,
    /// CHECK: must be the SOL treasury the network state names.
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: ORAO's request account for the candidate's seed; still empty.
    #[account(mut, address = tournament.orao_request @ TesoroError::WrongBackupAnswer)]
    pub request: UncheckedAccount<'info>,
    /// CHECK: ORAO's program, pinned.
    #[account(address = orao::PROGRAM_ID)]
    pub orao_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Anyone, while the latest request is an unanswered ORAO candidate whose request ORAO does not
/// have yet: creates it (`request_v2(seed)`). The payer loses at most `max_lamports`.
pub(crate) fn ask_orao(ctx: Context<AskOrao>, _n: u64, max_lamports: u64) -> Result<()> {
    let a = &ctx.accounts;
    let t = &a.tournament;
    require_stage(t, TournamentStage::Drawing)?;
    require!(
        t.req_asked == AskedFrom::Orao && t.req_pending,
        TesoroError::NotThisWindow
    );
    require!(a.request.data_is_empty(), TesoroError::BackupAlreadyAsked);
    let treasury = orao::treasury(&a.network_state.to_account_info())
        .ok_or_else(|| error!(TesoroError::InvalidAccount))?;
    require_keys_eq!(a.treasury.key(), treasury, TesoroError::InvalidAccount);

    let payer = a.payer.to_account_info();
    let before = payer.lamports();
    let ix = orao::request_v2(payer.key(), treasury, a.request.key(), t.orao_seed);
    anchor_lang::solana_program::program::invoke(
        &ix,
        &[
            payer.clone(),
            a.network_state.to_account_info(),
            a.treasury.to_account_info(),
            a.request.to_account_info(),
            a.system_program.to_account_info(),
            a.orao_program.to_account_info(),
        ],
    )?;
    check_payer(&payer, before, max_lamports)?;
    Ok(())
}

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct DrawFromOrao<'info> {
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    /// CHECK: the latest candidate's ORAO request account; parsed by `orao::answer`.
    #[account(address = tournament.orao_request @ TesoroError::WrongBackupAnswer)]
    pub request: UncheckedAccount<'info>,
}

/// Anyone: ORAO's answer to the latest candidate draws, at any time until a later request is
/// made. The draw's randomness is `sha256` of ORAO's 64 bytes.
pub(crate) fn draw_from_orao(ctx: Context<DrawFromOrao>, _n: u64) -> Result<()> {
    let t = &mut ctx.accounts.tournament;
    require!(t.req_asked == AskedFrom::Orao, TesoroError::StaleRequest);
    let answer = orao::answer(&ctx.accounts.request.to_account_info(), &t.orao_seed)
        .ok_or_else(|| error!(TesoroError::NotAnswered))?;
    finish_draw(t, hash(&answer).to_bytes())
}

// ---------------------------------------------------------------------------------------------
// Big prizes

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct ResolveBig<'info> {
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    /// The record covering the prize's point; leave out for a prize with no money.
    #[account(
        seeds = [V2, TXP_SEED, &n.to_le_bytes(), record.account.as_ref()],
        bump = record.bump
    )]
    pub record: Option<Box<Account<'info, TxpRecord>>>,
}

/// Anyone: resolves big prize `prize` (0 grand, then 1..=big count), strictly in order. The
/// record covering its drawn point wins it, unless that Account already won an earlier big prize
/// of this Tournament or was excluded: then the prize goes to the Rollover. There is no second
/// draw.
pub(crate) fn resolve_big(ctx: Context<ResolveBig>, n: u64, prize: u8) -> Result<()> {
    let t = &mut ctx.accounts.tournament;
    require_stage(t, TournamentStage::Drawn)?;
    require!(prize == t.big_resolved, TesoroError::ResolveOutOfOrder);
    require!(prize <= t.plan.big_count, TesoroError::NoSuchPrize);
    let which = if prize == 0 {
        Prize::Grand
    } else {
        Prize::Big(prize.saturating_sub(1))
    };
    let i = usize::from(prize);
    let (point, account, won) = match t.plan.plan().number(which) {
        None => (None, None, false),
        Some(number) => {
            let point = drawn(t, number)?;
            let record = ctx
                .accounts
                .record
                .as_ref()
                .ok_or_else(|| error!(TesoroError::MissingAccount))?;
            require!(record.covers(point), TesoroError::RecordDoesNotCover);
            let repeat = t.big_winners.iter().take(i).any(|w| *w == record.account);
            (
                Some(point),
                Some(record.account),
                !(record.excluded || repeat),
            )
        }
    };
    match (won, account) {
        (true, Some(account)) => {
            *t.big_winners.get_mut(i).ok_or(TesoroError::NoSuchPrize)? = account;
        }
        _ => t.big_to_rollover.set(prize),
    }
    t.big_resolved = prize.checked_add(1).ok_or_else(overflow)?;
    emit!(BigPrizeResolved {
        n,
        prize,
        point,
        account,
        won
    });
    Ok(())
}

#[derive(Accounts)]
#[instruction(n: u64, prize: u8, nullifier: [u8; 32])]
pub struct ClaimBig<'info> {
    /// Pays the claim record's rent (a sponsor, or the winner).
    #[account(mut)]
    pub payer: Signer<'info>,
    /// The winning Account's wallet.
    pub wallet: Signer<'info>,
    /// The ID-check key: co-signs only a claim for the person it verified.
    pub kyc: Signer<'info>,
    #[account(
        seeds = [V2, CONFIG_SEED],
        bump = config.bump,
        constraint = config.kyc_authority == kyc.key() @ TesoroError::Unauthorized
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(seeds = [V2, ACCOUNT_SEED, wallet.key().as_ref()], bump = account.bump)]
    pub account: Box<Account<'info, TesoroAccount>>,
    /// One per person per Tournament: a second big prize claimed by the same person fails here.
    #[account(
        init,
        payer = payer,
        space = KycClaim::SPACE,
        seeds = [V2, KYC_SEED, &n.to_le_bytes(), nullifier.as_ref()],
        bump
    )]
    pub kyc_claim: Box<Account<'info, KycClaim>>,
    #[account(mut, seeds = [V2, POOL_SEED, &n.to_le_bytes()], bump = tournament.pool_bump)]
    pub pool: Box<Account<'info, TokenAccount>>,
    /// The wallet's canonical USDO account (create it in the same transaction if missing).
    #[account(
        mut,
        associated_token::mint = config.usdo_mint,
        associated_token::authority = wallet,
        associated_token::token_program = token_program
    )]
    pub recipient: Box<Account<'info, TokenAccount>>,
    /// CHECK: the authority PDA; owns the Pool.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// The winner, co-signed by the ID-check key, inside the claim window: pays big prize `prize` to
/// the wallet's USDO account. The key signs the whole transaction, so the prize, the Account, the
/// recipient, the nullifier and `expiry` are all bound by its signature.
pub(crate) fn claim_big(
    ctx: Context<ClaimBig>,
    n: u64,
    prize: u8,
    _nullifier: [u8; 32],
    expiry: i64,
) -> Result<()> {
    let ts = now()?;
    let a = &ctx.accounts;
    let t = &a.tournament;
    require_stage(t, TournamentStage::Drawn)?;
    require!(ts <= expiry, TesoroError::KycExpired);
    require!(ts < t.claim_until(), TesoroError::ClaimWindowClosed);
    require!(t.big_claimable(prize), TesoroError::PrizeNotClaimable);
    let winner = t
        .big_winners
        .get(usize::from(prize))
        .ok_or(TesoroError::NoSuchPrize)?;
    require_keys_eq!(*winner, a.account.key(), TesoroError::NotTheWinner);
    let amount = t.plan.big_amount(prize);
    pay_from_authority(
        &a.token_program,
        a.pool.to_account_info(),
        a.recipient.to_account_info(),
        a.authority.to_account_info(),
        a.config.authority_bump,
        amount,
    )?;
    let account = a.account.key();
    let wallet = a.wallet.key();
    let claim = &mut ctx.accounts.kyc_claim;
    claim.bump = ctx.bumps.kyc_claim;
    claim.n = n;
    claim.prize = prize;
    claim.account = account;
    ctx.accounts.tournament.big_paid.set(prize);
    emit!(BigPrizeClaimed {
        n,
        prize,
        account,
        wallet,
        amount
    });
    Ok(())
}

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct VoidBig<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump, has_one = admin @ TesoroError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
}

/// Admin, inside the claim window and before payment: big prize `prize` goes to the Rollover.
/// There is no redraw.
pub(crate) fn void_big(ctx: Context<VoidBig>, n: u64, prize: u8) -> Result<()> {
    let t = &mut ctx.accounts.tournament;
    require_stage(t, TournamentStage::Drawn)?;
    require!(now()? < t.claim_until(), TesoroError::ClaimWindowClosed);
    require!(t.big_claimable(prize), TesoroError::PrizeNotClaimable);
    t.big_to_rollover.set(prize);
    emit!(BigPrizeVoided { n, prize });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Small prizes

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct PaySmall<'info> {
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        seeds = [V2, TXP_SEED, &n.to_le_bytes(), record.account.as_ref()],
        bump = record.bump
    )]
    pub record: Box<Account<'info, TxpRecord>>,
    /// The record's Account: its authority wallet gets the prize.
    #[account(address = record.account)]
    pub account: Box<Account<'info, TesoroAccount>>,
    #[account(mut, seeds = [V2, POOL_SEED, &n.to_le_bytes()], bump = tournament.pool_bump)]
    pub pool: Box<Account<'info, TokenAccount>>,
    /// The canonical USDO account of the Account's wallet (the caller creates it if missing);
    /// leave out when the record is excluded.
    #[account(
        mut,
        associated_token::mint = config.usdo_mint,
        associated_token::authority = account.authority,
        associated_token::token_program = token_program
    )]
    pub recipient: Option<Box<Account<'info, TokenAccount>>>,
    #[account(mut, address = config.rollover)]
    pub rollover: Box<Account<'info, TokenAccount>>,
    /// CHECK: the authority PDA; owns the Pool.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Anyone, inside the claim window: pays small prize `prize` to the wallet behind the record
/// covering its drawn point, or to the Rollover when that record is excluded. Once only.
pub(crate) fn pay_small(ctx: Context<PaySmall>, n: u64, prize: u32) -> Result<()> {
    let a = &ctx.accounts;
    let t = &a.tournament;
    require_stage(t, TournamentStage::Drawn)?;
    require!(now()? < t.claim_until(), TesoroError::ClaimWindowClosed);
    let number = t
        .plan
        .plan()
        .number(Prize::Small(prize))
        .ok_or_else(|| error!(TesoroError::NoSuchPrize))?;
    require!(!t.small_is_done(prize), TesoroError::PrizeNotClaimable);
    let point = drawn(t, number)?;
    require!(a.record.covers(point), TesoroError::RecordDoesNotCover);
    let to_rollover = a.record.excluded;
    let to = if to_rollover {
        a.rollover.to_account_info()
    } else {
        a.recipient
            .as_ref()
            .ok_or_else(|| error!(TesoroError::MissingAccount))?
            .to_account_info()
    };
    let amount = t.plan.small_prize;
    pay_from_authority(
        &a.token_program,
        a.pool.to_account_info(),
        to,
        a.authority.to_account_info(),
        a.config.authority_bump,
        amount,
    )?;
    let account = a.record.account;
    ctx.accounts.tournament.mark_small_done(prize);
    emit!(SmallPrizePaid {
        n,
        prize,
        point,
        account,
        amount,
        to_rollover
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Rollover and closing

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct RollOver<'info> {
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(mut, seeds = [V2, POOL_SEED, &n.to_le_bytes()], bump = tournament.pool_bump)]
    pub pool: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.rollover)]
    pub rollover: Box<Account<'info, TokenAccount>>,
    /// CHECK: the authority PDA; owns the Pool.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Anyone, after the claim window: everything still in the Pool (unclaimed, voided and unpaid
/// prizes) goes to the Rollover.
pub(crate) fn roll_over(ctx: Context<RollOver>, n: u64) -> Result<()> {
    let a = &ctx.accounts;
    require_stage(&a.tournament, TournamentStage::Drawn)?;
    require!(
        now()? >= a.tournament.claim_until(),
        TesoroError::ClaimWindowOpen
    );
    let amount = a.pool.amount;
    pay_from_authority(
        &a.token_program,
        a.pool.to_account_info(),
        a.rollover.to_account_info(),
        a.authority.to_account_info(),
        a.config.authority_bump,
        amount,
    )?;
    ctx.accounts.tournament.stage = TournamentStage::RolledOver;
    emit!(TournamentRolledOver { n, amount });
    Ok(())
}

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct CloseTournament<'info> {
    /// Who opened the Tournament: gets the Pool's rent back.
    /// CHECK: checked against the Tournament.
    #[account(mut, address = tournament.payer)]
    pub payer: UncheckedAccount<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(mut, seeds = [V2, POOL_SEED, &n.to_le_bytes()], bump = tournament.pool_bump)]
    pub pool: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.rollover)]
    pub rollover: Box<Account<'info, TokenAccount>>,
    /// CHECK: the authority PDA; owns the Pool.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Anyone, once rolled over: anything paid into the Pool since goes to the Rollover, the Pool is
/// closed and the Tournament stays as a tombstone.
pub(crate) fn close_tournament(ctx: Context<CloseTournament>, n: u64) -> Result<()> {
    let a = &ctx.accounts;
    require_stage(&a.tournament, TournamentStage::RolledOver)?;
    let late = a.pool.amount;
    if late > 0 {
        pay_from_authority(
            &a.token_program,
            a.pool.to_account_info(),
            a.rollover.to_account_info(),
            a.authority.to_account_info(),
            a.config.authority_bump,
            late,
        )?;
    }
    let seeds = authority_seeds(&a.config.authority_bump);
    let signer: &[&[&[u8]]] = &[&seeds];
    token::close_account(CpiContext::new_with_signer(
        a.token_program.to_account_info(),
        CloseAccount {
            account: a.pool.to_account_info(),
            destination: a.payer.to_account_info(),
            authority: a.authority.to_account_info(),
        },
        signer,
    ))?;
    ctx.accounts.tournament.stage = TournamentStage::Closed;
    emit!(TournamentRolledOver { n, amount: late });
    Ok(())
}

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct CloseRecord<'info> {
    /// CHECK: whoever paid the record's rent.
    #[account(mut, address = record.payer)]
    pub payer: UncheckedAccount<'info>,
    #[account(seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        mut,
        close = payer,
        seeds = [V2, TXP_SEED, &n.to_le_bytes(), record.account.as_ref()],
        bump = record.bump
    )]
    pub record: Box<Account<'info, TxpRecord>>,
}

/// Anyone, once the Tournament is closed: returns a TXP record's rent to whoever paid it.
pub(crate) fn close_record(ctx: Context<CloseRecord>, _n: u64) -> Result<()> {
    require_stage(&ctx.accounts.tournament, TournamentStage::Closed)
}

#[derive(Accounts)]
#[instruction(n: u64, k: u8)]
pub struct CloseShard<'info> {
    /// CHECK: whoever paid the shard's rent.
    #[account(mut, address = shard.payer)]
    pub payer: UncheckedAccount<'info>,
    #[account(seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        mut,
        close = payer,
        seeds = [V2, SHARD_SEED, &n.to_le_bytes(), &[k]],
        bump = shard.bump
    )]
    pub shard: Box<Account<'info, TxpShard>>,
}

/// Anyone, once the Tournament is closed: returns a TXP shard's rent to whoever paid it.
pub(crate) fn close_shard(ctx: Context<CloseShard>, _n: u64, _k: u8) -> Result<()> {
    require_stage(&ctx.accounts.tournament, TournamentStage::Closed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wallet(lamports: &mut u64, data: &mut [u8], owner: &Pubkey, check: impl Fn(&AccountInfo)) {
        let key = Pubkey::new_unique();
        check(&AccountInfo::new(
            &key, true, true, lamports, data, owner, false, 0,
        ));
    }

    #[test]
    fn a_provider_may_take_up_to_the_cap_and_must_leave_a_plain_wallet() {
        let system = anchor_lang::system_program::ID;
        let ok = |l: &mut u64| wallet(l, &mut [], &system, |p| check_payer(p, 1_000, 400).unwrap());
        ok(&mut 600);
        let over = |l: &mut u64| {
            wallet(l, &mut [], &system, |p| {
                assert!(check_payer(p, 1_000, 400).is_err())
            })
        };
        over(&mut 599);
        // Taken over by another program, or given data: refused whatever it cost.
        wallet(&mut 1_000, &mut [], &crate::ID, |p| {
            assert!(check_payer(p, 1_000, 400).is_err())
        });
        wallet(&mut 1_000, &mut [0], &system, |p| {
            assert!(check_payer(p, 1_000, 400).is_err())
        });
    }
}
