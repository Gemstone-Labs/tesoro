//! Admin settings: Config with its money accounts, the Invite gate and the sponsor.

use crate::error::{core_err, TesoroError};
use crate::ledger::Settings;
use crate::state::*;
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

/// Creates Config, the USDO mint (6 decimals, minted only by the authority PDA, no freeze
/// authority), the Reserve (USDC) and the Rollover (USDO), and pins them with the USDC mint and the
/// fee account. Only this program's upgrade authority may: whoever creates Config becomes its
/// admin, and after a deploy that must not be whoever calls first.
#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    /// CHECK: this program; its loader state is read by `registry::read_deploy`.
    #[account(address = crate::ID @ TesoroError::Unauthorized)]
    pub program: UncheckedAccount<'info>,
    /// CHECK: this program's ProgramData; its address is derived and its state tag checked.
    pub program_data: UncheckedAccount<'info>,
    #[account(init, payer = admin, space = Config::SPACE, seeds = [V2, CONFIG_SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: the authority PDA; owns no data, only signs.
    #[account(seeds = [V2, AUTHORITY_SEED], bump)]
    pub authority: UncheckedAccount<'info>,
    /// USDC: 6 decimals, so one base unit of USDC, USDO and Gemas is the same amount.
    #[account(mint::decimals = 6, mint::token_program = token_program)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(
        init,
        payer = admin,
        seeds = [V2, USDO_MINT_SEED],
        bump,
        mint::decimals = 6,
        mint::authority = authority,
        mint::token_program = token_program
    )]
    pub usdo_mint: Box<Account<'info, Mint>>,
    #[account(
        init,
        payer = admin,
        seeds = [V2, RESERVE_SEED],
        bump,
        token::mint = usdc_mint,
        token::authority = authority,
        token::token_program = token_program
    )]
    pub reserve: Box<Account<'info, TokenAccount>>,
    #[account(
        init,
        payer = admin,
        seeds = [V2, ROLLOVER_SEED],
        bump,
        token::mint = usdo_mint,
        token::authority = authority,
        token::token_program = token_program
    )]
    pub rollover: Box<Account<'info, TokenAccount>>,
    #[account(token::mint = usdc_mint, token::token_program = token_program)]
    pub fee_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn initialize_config(
    ctx: Context<InitializeConfig>,
    settings: Settings,
    kyc_authority: Pubkey,
) -> Result<()> {
    settings.validate().map_err(core_err)?;
    let a = &ctx.accounts;
    let deploy = super::registry::read_deploy(
        &a.program.to_account_info(),
        &a.program_data.to_account_info(),
    )
    .map_err(|_| error!(TesoroError::Unauthorized))?;
    require!(
        deploy.controller == Some(a.admin.key()),
        TesoroError::Unauthorized
    );
    require_keys_neq!(
        a.fee_account.key(),
        a.reserve.key(),
        TesoroError::AliasedAccount
    );
    let (admin, usdc_mint, usdo_mint, reserve, rollover, fee_account) = (
        a.admin.key(),
        a.usdc_mint.key(),
        a.usdo_mint.key(),
        a.reserve.key(),
        a.rollover.key(),
        a.fee_account.key(),
    );
    let c = &mut ctx.accounts.config;
    c.bump = ctx.bumps.config;
    c.admin = admin;
    c.rules_version = RULES_VERSION;
    c.usdc_mint = usdc_mint;
    c.usdo_mint = usdo_mint;
    c.reserve = reserve;
    c.rollover = rollover;
    c.fee_account = fee_account;
    c.authority_bump = ctx.bumps.authority;
    c.settings = settings;
    c.kyc_authority = kyc_authority;
    c.latest_tournament = 0;
    c.backup_vrf = BackupVrf::None;
    Ok(())
}

/// Admin: new settings (from the next Tournament opened: a running Tournament keeps its snapshot),
/// KYC key and fee account.
#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [V2, CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ TesoroError::Unauthorized
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(token::mint = config.usdc_mint)]
    pub fee_account: Box<Account<'info, TokenAccount>>,
}

pub(crate) fn update_config(
    ctx: Context<UpdateConfig>,
    settings: Settings,
    kyc_authority: Pubkey,
) -> Result<()> {
    settings.validate().map_err(core_err)?;
    let fee_account = ctx.accounts.fee_account.key();
    let c = &mut ctx.accounts.config;
    require_keys_neq!(fee_account, c.reserve, TesoroError::AliasedAccount);
    c.settings = settings;
    c.kyc_authority = kyc_authority;
    c.fee_account = fee_account;
    Ok(())
}

#[derive(Accounts)]
pub struct SetAdmin<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [V2, CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ TesoroError::Unauthorized
    )]
    pub config: Box<Account<'info, Config>>,
}

/// Admin: the draw's backup randomness for Tournaments opened from now on (each snapshots it).
pub(crate) fn set_backup_vrf(ctx: Context<SetAdmin>, backup: BackupVrf) -> Result<()> {
    ctx.accounts.config.backup_vrf = backup;
    Ok(())
}

pub(crate) fn set_admin(ctx: Context<SetAdmin>, new_admin: Pubkey) -> Result<()> {
    require_keys_neq!(new_admin, Pubkey::default(), TesoroError::Unauthorized);
    ctx.accounts.config.admin = new_admin;
    Ok(())
}

#[derive(Accounts)]
pub struct SetInviteGate<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [V2, CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ TesoroError::Unauthorized
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init_if_needed,
        payer = admin,
        space = InviteGate::SPACE,
        seeds = [V2, INVITE_GATE_SEED],
        bump
    )]
    pub invite_gate: Account<'info, InviteGate>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn set_invite_gate(
    ctx: Context<SetInviteGate>,
    required: bool,
    key: Pubkey,
) -> Result<()> {
    require!(
        !required || key != Pubkey::default(),
        TesoroError::InvalidAccount
    );
    let gate = &mut ctx.accounts.invite_gate;
    gate.bump = ctx.bumps.invite_gate;
    gate.required = required;
    gate.key = key;
    Ok(())
}

#[derive(Accounts)]
pub struct InitSponsor<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [V2, CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ TesoroError::Unauthorized
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = SponsorState::SPACE, seeds = [V2, SPONSOR_SEED], bump)]
    pub sponsor: Account<'info, SponsorState>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn init_sponsor(
    ctx: Context<InitSponsor>,
    relayer: Pubkey,
    accounts_cap: u64,
    profiles_cap: u64,
) -> Result<()> {
    let s = &mut ctx.accounts.sponsor;
    s.bump = ctx.bumps.sponsor;
    s.relayer = relayer;
    s.paused = false;
    s.accounts_cap = accounts_cap;
    s.accounts_spent = 0;
    s.profiles_cap = profiles_cap;
    s.profiles_spent = 0;
    Ok(())
}

#[derive(Accounts)]
pub struct SetSponsor<'info> {
    pub admin: Signer<'info>,
    #[account(
        seeds = [V2, CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ TesoroError::Unauthorized
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [V2, SPONSOR_SEED], bump = sponsor.bump)]
    pub sponsor: Account<'info, SponsorState>,
}

pub(crate) fn set_sponsor(
    ctx: Context<SetSponsor>,
    relayer: Pubkey,
    paused: bool,
    accounts_cap: u64,
    profiles_cap: u64,
) -> Result<()> {
    let s = &mut ctx.accounts.sponsor;
    s.relayer = relayer;
    s.paused = paused;
    s.accounts_cap = accounts_cap;
    s.profiles_cap = profiles_cap;
    Ok(())
}
