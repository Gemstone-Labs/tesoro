//! The Tournament draw (spec "The Tournament lifecycle"): sealing lays every TXP record end to end,
//! the admin may exclude a cheating Account during review, one VRF answer picks a point per prize,
//! big prizes resolve in order and are claimed after the ID check, small prizes are pushed to the
//! winners' wallets, and everything unpaid rolls forward. Every step but `exclude` and `void_big`
//! is open to anyone, and each is safe to repeat after a restart.

use crate::error::TesoroError;
use crate::instructions::money::{authority_seeds, send};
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
use tournament_rules::draw::{drawn_point, drawn_point_preimage};
use tournament_rules::plan::{frozen_prize_money, prize_plan, Prize};

/// A request unanswered for this long may be made again: the queue drops it after 120 s.
pub const DRAW_RETRY_SECS: i64 = 150;

fn overflow() -> Error {
    ProgramError::ArithmeticOverflow.into()
}

fn tournament_seeds(n: &u64) -> [u8; 8] {
    n.to_le_bytes()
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

fn bit(map: u16, i: u8) -> bool {
    map & (1 << i) != 0
}

// ---------------------------------------------------------------------------------------------
// Sealing

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct Seal<'info> {
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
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
            infos[..i].iter().all(|other| other.key != info.key),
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
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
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
        total_txp: total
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
    #[account(seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        mut,
        seeds = [V2, TXP_SEED, &tournament_seeds(&n), record.account.as_ref()],
        bump = record.bump
    )]
    pub record: Box<Account<'info, TxpRecord>>,
}

/// Admin, during review: excludes a cheating Account. Its TXP stays on the line, so nobody else's
/// range moves; any prize that lands on it rolls forward.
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

/// The request instruction for `nonce`: answered by `draw_callback` with `[tournament, marker]`.
fn draw_request(payer: Pubkey, queue: Pubkey, tournament: Pubkey, nonce: u64) -> Instruction {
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
pub struct RequestDraw<'info> {
    /// Pays the VRF fee.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    /// Tournament `n − 1`; leave out for Tournament 1.
    #[account(
        seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n.saturating_sub(1))],
        bump = previous.bump
    )]
    pub previous: Option<Box<Account<'info, Tournament>>>,
    #[account(mut, seeds = [V2, POOL_SEED, &tournament_seeds(&n)], bump = tournament.pool_bump)]
    pub pool: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.rollover)]
    pub rollover: Box<Account<'info, TokenAccount>>,
    /// CHECK: the authority PDA; owns the Pool and the Rollover.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: the base-layer VRF queue, pinned.
    #[account(mut, address = DEFAULT_QUEUE)]
    pub oracle_queue: AccountInfo<'info>,
    pub token_program: Program<'info, Token>,
}

/// Anyone, once review is over and Tournament `n − 1` has requested its own draw: freezes the
/// prize money (the Pool and the Rollover, at most the Payout cap), plans the prizes from the
/// rules snapshot, leaves exactly the promised prizes in the Pool (the rest to the Rollover, or
/// the shortfall from it) and asks the VRF for one answer. With nothing to pay, no VRF is asked:
/// the Tournament is rolled over at once.
pub(crate) fn request_draw(ctx: Context<RequestDraw>, n: u64) -> Result<()> {
    let a = &ctx.accounts;
    let t = &a.tournament;
    require_stage(t, TournamentStage::Sealed)?;
    require!(now()? >= t.review_until(), TesoroError::ReviewNotOver);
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

    let bump = [a.config.authority_bump];
    let seeds = authority_seeds(&bump[0]);
    let signer: &[&[&[u8]]] = &[&seeds];
    let program = a.token_program.to_account_info();
    let (pool_info, rollover_info) = (a.pool.to_account_info(), a.rollover.to_account_info());
    let authority = a.authority.to_account_info();
    if promised > pool {
        send(
            &program,
            rollover_info,
            pool_info,
            authority,
            signer,
            promised - pool,
        )?;
    } else if pool > promised {
        send(
            &program,
            pool_info,
            rollover_info,
            authority,
            signer,
            pool - promised,
        )?;
    }

    let t = &mut ctx.accounts.tournament;
    t.frozen = frozen;
    t.plan = plan;
    if promised == 0 {
        t.stage = TournamentStage::RolledOver;
        emit!(DrawRequested {
            n,
            frozen,
            promised,
            nonce: None
        });
        return Ok(());
    }
    let nonce = t.req_nonce;
    t.req_at = now()?;
    t.req_pending = true;
    t.stage = TournamentStage::Drawing;
    let ix = draw_request(
        ctx.accounts.payer.key(),
        ctx.accounts.oracle_queue.key(),
        ctx.accounts.tournament.key(),
        nonce,
    );
    ctx.accounts
        .invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;
    emit!(DrawRequested {
        n,
        frozen,
        promised,
        nonce: Some(nonce)
    });
    Ok(())
}

#[vrf]
#[derive(Accounts)]
#[instruction(n: u64)]
pub struct RetryDraw<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    /// CHECK: the base-layer VRF queue, pinned.
    #[account(mut, address = DEFAULT_QUEUE)]
    pub oracle_queue: AccountInfo<'info>,
}

/// Anyone, when the request has gone unanswered for `DRAW_RETRY_SECS`: asks again under a new
/// nonce, which makes any late answer to the old request stale. The frozen amount and the plan do
/// not change.
pub(crate) fn retry_draw(ctx: Context<RetryDraw>, n: u64) -> Result<()> {
    let ts = now()?;
    let t = &mut ctx.accounts.tournament;
    require_stage(t, TournamentStage::Drawing)?;
    require!(
        t.req_pending && ts >= t.req_at.saturating_add(DRAW_RETRY_SECS),
        TesoroError::RetryTooEarly
    );
    let nonce = t.req_nonce.checked_add(1).ok_or_else(overflow)?;
    t.req_nonce = nonce;
    t.req_at = ts;
    let ix = draw_request(
        ctx.accounts.payer.key(),
        ctx.accounts.oracle_queue.key(),
        ctx.accounts.tournament.key(),
        nonce,
    );
    ctx.accounts
        .invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;
    emit!(DrawRequested {
        n,
        frozen: ctx.accounts.tournament.frozen,
        promised: ctx.accounts.tournament.plan.promised().unwrap_or(0),
        nonce: Some(nonce)
    });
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
    /// CHECK: names the request this answer is for: `["drawreq", tournament, nonce]` of the one
    /// outstanding request. The account itself never exists.
    #[account(
        constraint = request.key() == Tournament::request_marker(&tournament.key(), tournament.req_nonce)
            @ TesoroError::StaleRequest
    )]
    pub request: UncheckedAccount<'info>,
}

/// The VRF program, signing with this program's scoped identity: the one answer to the
/// outstanding request. Any other answer is refused.
pub(crate) fn draw_callback(ctx: Context<DrawCallback>, randomness: [u8; 32]) -> Result<()> {
    let t = &mut ctx.accounts.tournament;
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

// ---------------------------------------------------------------------------------------------
// Big prizes

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct ResolveBig<'info> {
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    /// The record covering the prize's point; leave out for a prize with no money.
    #[account(
        seeds = [V2, TXP_SEED, &tournament_seeds(&n), record.account.as_ref()],
        bump = record.bump
    )]
    pub record: Option<Box<Account<'info, TxpRecord>>>,
}

/// Anyone: resolves big prize `prize` (0 grand, then 1..=big count), strictly in order. The
/// record covering its drawn point wins it, unless that Account already won an earlier big prize
/// of this Tournament or was excluded: then the prize rolls forward. There is no second draw.
pub(crate) fn resolve_big(ctx: Context<ResolveBig>, n: u64, prize: u8) -> Result<()> {
    let t = &mut ctx.accounts.tournament;
    require_stage(t, TournamentStage::Drawn)?;
    require!(prize == t.big_resolved, TesoroError::ResolveOutOfOrder);
    require!(prize <= t.plan.big_count, TesoroError::NoSuchPrize);
    let which = if prize == 0 {
        Prize::Grand
    } else {
        Prize::Big(prize - 1)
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
            let repeat = t.big_winners[..i].contains(&record.account);
            (
                Some(point),
                Some(record.account),
                !(record.excluded || repeat),
            )
        }
    };
    match (won, account) {
        (true, Some(account)) => t.big_winners[i] = account,
        _ => t.big_rolled |= 1 << prize,
    }
    t.big_resolved = prize + 1;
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
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(seeds = [V2, ACCOUNT_SEED, wallet.key().as_ref()], bump = account.bump)]
    pub account: Box<Account<'info, TesoroAccount>>,
    /// One per person per Tournament: a second big prize claimed by the same person fails here.
    #[account(
        init,
        payer = payer,
        space = KycClaim::SPACE,
        seeds = [V2, KYC_SEED, &tournament_seeds(&n), nullifier.as_ref()],
        bump
    )]
    pub kyc_claim: Box<Account<'info, KycClaim>>,
    #[account(mut, seeds = [V2, POOL_SEED, &tournament_seeds(&n)], bump = tournament.pool_bump)]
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
    require!(
        prize < t.big_resolved && !bit(t.big_rolled, prize) && !bit(t.big_paid, prize),
        TesoroError::PrizeNotClaimable
    );
    require_keys_eq!(
        t.big_winners[usize::from(prize)],
        a.account.key(),
        TesoroError::NotTheWinner
    );
    let amount = t.plan.big_amount(prize);
    let bump = [a.config.authority_bump];
    let seeds = authority_seeds(&bump[0]);
    send(
        &a.token_program.to_account_info(),
        a.pool.to_account_info(),
        a.recipient.to_account_info(),
        a.authority.to_account_info(),
        &[&seeds],
        amount,
    )?;
    let account = a.account.key();
    let wallet = a.wallet.key();
    let claim = &mut ctx.accounts.kyc_claim;
    claim.bump = ctx.bumps.kyc_claim;
    claim.n = n;
    claim.prize = prize;
    claim.account = account;
    ctx.accounts.tournament.big_paid |= 1 << prize;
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
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
}

/// Admin, inside the claim window and before payment: big prize `prize` rolls forward. There is
/// no redraw.
pub(crate) fn void_big(ctx: Context<VoidBig>, n: u64, prize: u8) -> Result<()> {
    let t = &mut ctx.accounts.tournament;
    require_stage(t, TournamentStage::Drawn)?;
    require!(now()? < t.claim_until(), TesoroError::ClaimWindowClosed);
    require!(
        prize < t.big_resolved && !bit(t.big_rolled, prize) && !bit(t.big_paid, prize),
        TesoroError::PrizeNotClaimable
    );
    t.big_rolled |= 1 << prize;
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
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        seeds = [V2, TXP_SEED, &tournament_seeds(&n), record.account.as_ref()],
        bump = record.bump
    )]
    pub record: Box<Account<'info, TxpRecord>>,
    /// The record's Account: its authority wallet gets the prize.
    #[account(address = record.account)]
    pub account: Box<Account<'info, TesoroAccount>>,
    #[account(mut, seeds = [V2, POOL_SEED, &tournament_seeds(&n)], bump = tournament.pool_bump)]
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
    let bump = [a.config.authority_bump];
    let seeds = authority_seeds(&bump[0]);
    send(
        &a.token_program.to_account_info(),
        a.pool.to_account_info(),
        to,
        a.authority.to_account_info(),
        &[&seeds],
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
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(mut, seeds = [V2, POOL_SEED, &tournament_seeds(&n)], bump = tournament.pool_bump)]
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
    let bump = [a.config.authority_bump];
    let seeds = authority_seeds(&bump[0]);
    send(
        &a.token_program.to_account_info(),
        a.pool.to_account_info(),
        a.rollover.to_account_info(),
        a.authority.to_account_info(),
        &[&seeds],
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
    #[account(mut, seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(mut, seeds = [V2, POOL_SEED, &tournament_seeds(&n)], bump = tournament.pool_bump)]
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
    let bump = [a.config.authority_bump];
    let seeds = authority_seeds(&bump[0]);
    let signer: &[&[&[u8]]] = &[&seeds];
    let program = a.token_program.to_account_info();
    let late = a.pool.amount;
    if late > 0 {
        send(
            &program,
            a.pool.to_account_info(),
            a.rollover.to_account_info(),
            a.authority.to_account_info(),
            signer,
            late,
        )?;
    }
    token::close_account(CpiContext::new_with_signer(
        program,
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
    #[account(seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        mut,
        close = payer,
        seeds = [V2, TXP_SEED, &tournament_seeds(&n), record.account.as_ref()],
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
    #[account(seeds = [V2, TOURNAMENT_SEED, &tournament_seeds(&n)], bump = tournament.bump)]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        mut,
        close = payer,
        seeds = [V2, SHARD_SEED, &tournament_seeds(&n), &[k]],
        bump = shard.bump
    )]
    pub shard: Box<Account<'info, TxpShard>>,
}

/// Anyone, once the Tournament is closed: returns a TXP shard's rent to whoever paid it.
pub(crate) fn close_shard(ctx: Context<CloseShard>, _n: u64, _k: u8) -> Result<()> {
    require_stage(&ctx.accounts.tournament, TournamentStage::Closed)
}
