//! Accounts, Profiles and Protections.

use crate::error::{core_err, TesoroError};
use crate::state::*;
use crate::util::{move_lamports, now};
use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct CreateAccount<'info> {
    /// The wallet the Account belongs to. It signs but pays nothing: a wallet with no SOL can own an
    /// Account whose rent the sponsor covers.
    pub authority: Signer<'info>,
    #[account(
        init,
        payer = payer,
        space = TesoroAccount::SPACE,
        seeds = [V2, ACCOUNT_SEED, authority.key().as_ref()],
        bump
    )]
    pub account: Account<'info, TesoroAccount>,
    /// CHECK: the Invite gate (`["v2", "invite_gate"]`), read by hand: no account means the gate is
    /// off. When it is on the Invite key must also sign, passed as the first remaining account.
    #[account(seeds = [V2, INVITE_GATE_SEED], bump)]
    pub invite_gate: UncheckedAccount<'info>,
    /// Pays the rent: the authority itself, or (with `sponsor`) the sponsor's relayer, which is
    /// repaid in the same instruction.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [V2, SPONSOR_SEED], bump = sponsor.bump)]
    pub sponsor: Option<Account<'info, SponsorState>>,
    pub system_program: Program<'info, System>,
}

fn require_invite(ctx: &Context<CreateAccount>) -> Result<()> {
    let info = ctx.accounts.invite_gate.to_account_info();
    if info.owner != &crate::ID || info.data_is_empty() {
        return Ok(());
    }
    let gate = InviteGate::try_deserialize(&mut &info.data.borrow()[..])?;
    if !gate.required {
        return Ok(());
    }
    let signed = ctx
        .remaining_accounts
        .first()
        .is_some_and(|k| k.is_signer && *k.key == gate.key);
    require!(signed, TesoroError::InviteRequired);
    Ok(())
}

pub(crate) fn create_account(ctx: Context<CreateAccount>) -> Result<()> {
    require_invite(&ctx)?;
    require_payer(
        &ctx.accounts.payer.key(),
        &ctx.accounts.authority.key(),
        ctx.accounts.sponsor.is_some(),
    )?;
    let account = &mut ctx.accounts.account;
    account.bump = ctx.bumps.account;
    account.authority = ctx.accounts.authority.key();
    account.gemas = 0;
    account.next_match = 0;
    account.open_matches = 0;
    if let Some(sponsor) = ctx.accounts.sponsor.as_mut() {
        let rent = Rent::get()?.minimum_balance(TesoroAccount::SPACE);
        let payer = ctx.accounts.payer.to_account_info();
        repay(sponsor, &payer, rent, Spend::Account)?;
    }
    Ok(())
}

/// Which cap a sponsored rent counts against.
#[derive(Clone, Copy)]
enum Spend {
    Account,
    Profile,
}

/// Repays the relayer that fronted rent the sponsor never gets back, against the cap.
fn repay<'info>(
    sponsor: &mut Account<'info, SponsorState>,
    payer: &AccountInfo<'info>,
    amount: u64,
    spend: Spend,
) -> Result<()> {
    require!(!sponsor.paused, TesoroError::SponsorPaused);
    require_keys_eq!(sponsor.relayer, *payer.key, TesoroError::NotSponsorRelayer);
    let (spent, cap, over) = match spend {
        Spend::Account => (
            sponsor.accounts_spent,
            sponsor.accounts_cap,
            TesoroError::AccountsSponsorCap,
        ),
        Spend::Profile => (
            sponsor.profiles_spent,
            sponsor.profiles_cap,
            TesoroError::ProfilesSponsorCap,
        ),
    };
    let after = spent
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    if after > cap {
        return Err(over.into());
    }
    let sponsor_info = sponsor.to_account_info();
    let keep = Rent::get()?.minimum_balance(sponsor_info.data_len());
    require!(
        sponsor_info.lamports().saturating_sub(amount) >= keep && sponsor_info.lamports() >= amount,
        TesoroError::SponsorShort
    );
    move_lamports(&sponsor_info, payer, amount)?;
    match spend {
        Spend::Account => sponsor.accounts_spent = after,
        Spend::Profile => sponsor.profiles_spent = after,
    }
    Ok(())
}

/// A payer other than the wallet itself pays only through the sponsor, who repays them.
fn require_payer(payer: &Pubkey, authority: &Pubkey, has_sponsor: bool) -> Result<()> {
    require!(
        has_sponsor || payer == authority,
        TesoroError::PayerNeedsSponsor
    );
    Ok(())
}

/// The Account's authority sets its display name and picture. The first call creates the Profile
/// (the authority pays its rent, or the sponsor does).
#[derive(Accounts)]
pub struct SetProfile<'info> {
    pub authority: Signer<'info>,
    #[account(
        seeds = [V2, ACCOUNT_SEED, authority.key().as_ref()],
        bump = account.bump
    )]
    pub account: Account<'info, TesoroAccount>,
    #[account(
        init_if_needed,
        payer = payer,
        space = Profile::SPACE,
        seeds = [V2, PROFILE_SEED, account.key().as_ref()],
        bump
    )]
    pub profile: Account<'info, Profile>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [V2, SPONSOR_SEED], bump = sponsor.bump)]
    pub sponsor: Option<Account<'info, SponsorState>>,
    pub system_program: Program<'info, System>,
}

fn touch_profile(profile: &mut Profile, account: Pubkey, bump: u8) {
    if profile.account == Pubkey::default() {
        profile.bump = bump;
        profile.account = account;
        profile.name_len = 0;
        profile.name = [0; PROFILE_NAME_MAX];
        profile.avatar = AvatarChoice::Default;
        profile.name_wallet = Pubkey::default();
    }
}

pub(crate) fn set_profile(
    ctx: Context<SetProfile>,
    name: String,
    avatar: AvatarChoice,
) -> Result<()> {
    let bytes = name.as_bytes();
    require!(Profile::name_is_valid(bytes), TesoroError::InvalidName);
    require!(Profile::avatar_is_valid(avatar), TesoroError::InvalidAvatar);
    require_payer(
        &ctx.accounts.payer.key(),
        &ctx.accounts.authority.key(),
        ctx.accounts.sponsor.is_some(),
    )?;
    let profile = &mut ctx.accounts.profile;
    let fresh = profile.account == Pubkey::default();
    touch_profile(profile, ctx.accounts.account.key(), ctx.bumps.profile);
    profile.name_len = u8::try_from(bytes.len()).map_err(|_| TesoroError::InvalidName)?;
    profile.name = [0; PROFILE_NAME_MAX];
    profile
        .name
        .get_mut(..bytes.len())
        .ok_or(TesoroError::InvalidName)?
        .copy_from_slice(bytes);
    profile.avatar = avatar;
    if let (true, Some(sponsor)) = (fresh, ctx.accounts.sponsor.as_mut()) {
        let payer = ctx.accounts.payer.to_account_info();
        repay(
            sponsor,
            &payer,
            Rent::get()?.minimum_balance(Profile::SPACE),
            Spend::Profile,
        )?;
    }
    Ok(())
}

/// Attaches a Solana wallet whose .sol name should show for this Player. The wallet must sign the
/// same transaction. Without `wallet` the link is cleared.
#[derive(Accounts)]
pub struct SetNameWallet<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        seeds = [V2, ACCOUNT_SEED, authority.key().as_ref()],
        bump = account.bump
    )]
    pub account: Account<'info, TesoroAccount>,
    #[account(
        init_if_needed,
        payer = authority,
        space = Profile::SPACE,
        seeds = [V2, PROFILE_SEED, account.key().as_ref()],
        bump
    )]
    pub profile: Account<'info, Profile>,
    pub wallet: Option<Signer<'info>>,
    pub system_program: Program<'info, System>,
}

pub(crate) fn set_name_wallet(ctx: Context<SetNameWallet>) -> Result<()> {
    let profile = &mut ctx.accounts.profile;
    touch_profile(profile, ctx.accounts.account.key(), ctx.bumps.profile);
    profile.name_wallet = ctx
        .accounts
        .wallet
        .as_ref()
        .map_or(Pubkey::default(), |w| w.key());
    Ok(())
}

/// Sets a Protection of the owner's Account; creates its Protections account on first use.
#[derive(Accounts)]
pub struct SetProtection<'info> {
    #[account(mut)]
    pub owner_authority: Signer<'info>,
    #[account(
        seeds = [V2, ACCOUNT_SEED, owner_authority.key().as_ref()],
        bump = owner_account.bump
    )]
    pub owner_account: Account<'info, TesoroAccount>,
    #[account(
        init_if_needed,
        payer = owner_authority,
        space = ProtectionsState::SPACE,
        seeds = [V2, PROTECTIONS_SEED, owner_account.key().as_ref()],
        bump
    )]
    pub protections: Account<'info, ProtectionsState>,
    pub system_program: Program<'info, System>,
}

fn touch_protections(ctx: &mut Context<SetProtection>) {
    let account = ctx.accounts.owner_account.key();
    let p = &mut ctx.accounts.protections;
    if p.account == Pubkey::default() {
        p.bump = ctx.bumps.protections;
        p.account = account;
        p.inner = Default::default();
    }
}

/// A lower Entry Limit (Gema base units) applies at once, a higher one (or none, zero) 24 hours
/// later.
pub(crate) fn set_entry_limit(mut ctx: Context<SetProtection>, gemas: u64) -> Result<()> {
    touch_protections(&mut ctx);
    let ts = now()?;
    let a = ctx.accounts;
    a.protections
        .inner
        .entry_limit
        .set_limit(ts, gemas)
        .map_err(core_err)?;
    let l = a.protections.inner.entry_limit;
    emit!(EntryLimitSet {
        account: a.owner_account.key(),
        gemas: l.effective(ts),
        pending_gemas: l.pending_gemas,
        pending_at: l.pending_at,
    });
    Ok(())
}

/// Starts a Break (1 to 42 days) or extends the one running. It can never be shortened.
pub(crate) fn set_break(mut ctx: Context<SetProtection>, days: u16) -> Result<()> {
    touch_protections(&mut ctx);
    let a = ctx.accounts;
    a.protections
        .inner
        .set_break(now()?, days)
        .map_err(core_err)?;
    emit!(BreakSet {
        account: a.owner_account.key(),
        until: a.protections.inner.break_until,
    });
    Ok(())
}

/// Starts a Self-Exclusion (6 to 60 months) or extends the one running.
pub(crate) fn set_self_exclusion(mut ctx: Context<SetProtection>, months: u16) -> Result<()> {
    touch_protections(&mut ctx);
    let a = ctx.accounts;
    a.protections
        .inner
        .set_self_exclusion(now()?, months)
        .map_err(core_err)?;
    emit!(SelfExclusionSet {
        account: a.owner_account.key(),
        until: a.protections.inner.self_exclusion_until,
    });
    Ok(())
}
