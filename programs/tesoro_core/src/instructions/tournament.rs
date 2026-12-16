//! Opening Tournaments (spec "Tournament"). Sealing, the draw and payouts: `draw`.

use crate::error::core_err;
use crate::ledger;
use crate::state::*;
use crate::util::now;
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct OpenTournament<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// Tournament `n − 1`; leave out for Tournament 1.
    #[account(
        seeds = [V2, TOURNAMENT_SEED, &n.saturating_sub(1).to_le_bytes()],
        bump = previous.bump
    )]
    pub previous: Option<Box<Account<'info, Tournament>>>,
    #[account(
        init,
        payer = payer,
        space = Tournament::SPACE,
        seeds = [V2, TOURNAMENT_SEED, &n.to_le_bytes()],
        bump
    )]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        init,
        payer = payer,
        seeds = [V2, POOL_SEED, &n.to_le_bytes()],
        bump,
        token::mint = usdo_mint,
        token::authority = authority,
        token::token_program = token_program
    )]
    pub pool: Box<Account<'info, TokenAccount>>,
    #[account(address = config.usdo_mint)]
    pub usdo_mint: Box<Account<'info, Mint>>,
    /// CHECK: the authority PDA; owns the Pool.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Anyone: opens Tournament `n`, the one after the latest, once that one has ended. It starts where
/// the previous one ended (Tournament 1: now), lasts the Config length in force now, and snapshots
/// the prize rules, Payout cap, windows and the draw's backup randomness. A number is never opened twice: the account stays.
pub(crate) fn open_tournament(ctx: Context<OpenTournament>, n: u64) -> Result<()> {
    let a = &ctx.accounts;
    let settings = a.config.settings;
    let backup_vrf = a.config.backup_vrf;
    let prev_end = a.previous.as_ref().map(|p| p.end);
    let (start, end) = ledger::next_window(
        n,
        a.config.latest_tournament,
        prev_end,
        now()?,
        settings.tournament_secs,
    )
    .map_err(core_err)?;
    let t = &mut ctx.accounts.tournament;
    t.bump = ctx.bumps.tournament;
    t.rules_version = RULES_VERSION;
    t.n = n;
    t.start = start;
    t.end = end;
    t.rules = TournamentRules::of(&settings);
    t.backup_vrf = backup_vrf;
    t.stage = TournamentStage::Running;
    t.pool_bump = ctx.bumps.pool;
    t.total_txp = 0;
    t.payer = ctx.accounts.payer.key();
    ctx.accounts.config.latest_tournament = n;
    emit!(TournamentOpened { n, start, end });
    Ok(())
}
