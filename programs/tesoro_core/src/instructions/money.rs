//! Buying Gemas and cashing USDO out (spec "Buying and cashing out").
//!
//! USDO is minted only against USDC moved into the Reserve and burned on every cash-out, so the
//! Reserve always holds at least one USDC per USDO. Anyone may donate USDC to the Reserve or burn
//! USDO directly; neither blocks anything, and the surplus is Tesoro's (`sweep_surplus`).

use crate::error::{core_err, TesoroError};
use crate::ledger::{self, CoreError};
use crate::state::*;
use crate::util::{now, require_can_play};
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};

pub(crate) fn authority_seeds(bump: &u8) -> [&[u8]; 3] {
    [V2, AUTHORITY_SEED, std::slice::from_ref(bump)]
}

/// An SPL transfer signed by `authority` (a wallet, or the authority PDA with `signer` seeds).
pub(crate) fn send<'info>(
    program: &AccountInfo<'info>,
    from: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    signer: &[&[&[u8]]],
    amount: u64,
) -> Result<()> {
    token::transfer(
        CpiContext::new_with_signer(
            program.clone(),
            Transfer {
                from,
                to,
                authority,
            },
            signer,
        ),
        amount,
    )
}

#[derive(Accounts)]
pub struct BuyGemas<'info> {
    /// Owns the Account and the paying token account, and signs the payment.
    pub wallet: Signer<'info>,
    #[account(
        mut,
        seeds = [V2, ACCOUNT_SEED, wallet.key().as_ref()],
        bump = account.bump
    )]
    pub account: Box<Account<'info, TesoroAccount>>,
    /// CHECK: the Account's Protections address; empty when none is set.
    #[account(seeds = [V2, PROTECTIONS_SEED, account.key().as_ref()], bump)]
    pub protections: UncheckedAccount<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// The latest Tournament; it must be running.
    #[account(
        seeds = [V2, TOURNAMENT_SEED, &config.latest_tournament.to_le_bytes()],
        bump = tournament.bump
    )]
    pub tournament: Box<Account<'info, Tournament>>,
    #[account(
        mut,
        seeds = [V2, POOL_SEED, &tournament.n.to_le_bytes()],
        bump = tournament.pool_bump
    )]
    pub pool: Box<Account<'info, TokenAccount>>,
    /// The wallet's USDC account (paying with USDC) or USDO account (paying with USDO).
    #[account(mut, token::authority = wallet)]
    pub source: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.reserve)]
    pub reserve: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.fee_account)]
    pub fee_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.usdo_mint)]
    pub usdo_mint: Box<Account<'info, Mint>>,
    /// CHECK: the authority PDA; signs for the Reserve and mints USDO.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Buys `amount` Gemas (base units, whole Gemas). Paying with USDC: the Purchase Fee goes to the
/// fee account, the rest into the Reserve and the same amount of USDO is minted into the current
/// Pool. Paying with USDO: the fee part of the USDO is burned and that much USDC moves from the
/// Reserve to the fee account; the rest of the USDO goes into the Pool. The Gemas arrive in the same
/// instruction.
pub(crate) fn buy_gemas(
    ctx: Context<BuyGemas>,
    amount: u64,
    max_fee_bps: u16,
    pay_with: PayWith,
) -> Result<()> {
    require_can_play(&ctx.accounts.protections.to_account_info())?;
    let a = &ctx.accounts;
    if !a.tournament.window().sells(now()?) {
        return Err(core_err(CoreError::NoRunningTournament));
    }
    let quote = ledger::purchase(amount, a.config.settings.purchase_fee_bps, max_fee_bps)
        .map_err(core_err)?;
    let program = a.token_program.to_account_info();
    let bump = a.config.authority_bump;
    let seeds = authority_seeds(&bump);
    let signer = &[&seeds[..]];
    let source = a.source.to_account_info();
    let wallet = a.wallet.to_account_info();
    match pay_with {
        PayWith::Usdc => {
            require_keys_eq!(a.source.mint, a.config.usdc_mint, TesoroError::WrongMint);
            if quote.fee > 0 {
                send(
                    &program,
                    source.clone(),
                    a.fee_account.to_account_info(),
                    wallet.clone(),
                    &[],
                    quote.fee,
                )?;
            }
            send(
                &program,
                source.clone(),
                a.reserve.to_account_info(),
                wallet.clone(),
                &[],
                quote.to_pool,
            )?;
            token::mint_to(
                CpiContext::new_with_signer(
                    program.clone(),
                    MintTo {
                        mint: a.usdo_mint.to_account_info(),
                        to: a.pool.to_account_info(),
                        authority: a.authority.to_account_info(),
                    },
                    signer,
                ),
                quote.to_pool,
            )?;
        }
        PayWith::Usdo => {
            require_keys_eq!(a.source.mint, a.config.usdo_mint, TesoroError::WrongMint);
            if quote.fee > 0 {
                token::burn(
                    CpiContext::new(
                        program.clone(),
                        Burn {
                            mint: a.usdo_mint.to_account_info(),
                            from: source.clone(),
                            authority: wallet.clone(),
                        },
                    ),
                    quote.fee,
                )?;
                send(
                    &program,
                    a.reserve.to_account_info(),
                    a.fee_account.to_account_info(),
                    a.authority.to_account_info(),
                    signer,
                    quote.fee,
                )?;
            }
            send(
                &program,
                source.clone(),
                a.pool.to_account_info(),
                wallet.clone(),
                &[],
                quote.to_pool,
            )?;
        }
    }
    let (account_key, wallet, n) = (a.account.key(), a.wallet.key(), a.tournament.n);
    let account = &mut ctx.accounts.account;
    account.gemas = account
        .gemas
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    emit!(GemasBought {
        account: account_key,
        wallet,
        gemas: amount,
        pay_with,
        fee: quote.fee,
        to_pool: quote.to_pool,
        tournament: n,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CashOut<'info> {
    /// Owns the USDO being cashed out. Never blocked by a Protection.
    pub wallet: Signer<'info>,
    #[account(seeds = [V2, CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, token::mint = config.usdo_mint, token::authority = wallet)]
    pub source: Box<Account<'info, TokenAccount>>,
    /// Where the USDC goes (any USDC account the wallet names).
    #[account(mut, token::mint = config.usdc_mint)]
    pub destination: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.reserve)]
    pub reserve: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.fee_account)]
    pub fee_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.usdo_mint)]
    pub usdo_mint: Box<Account<'info, Mint>>,
    /// CHECK: the authority PDA; signs for the Reserve.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Burns `amount` USDO (at least 1) and pays `amount − fee` USDC to `destination` and the Cash-out
/// Fee to the fee account, refusing if the Player would receive less than `min_received`.
pub(crate) fn cash_out(ctx: Context<CashOut>, amount: u64, min_received: u64) -> Result<()> {
    let a = &ctx.accounts;
    require_keys_neq!(
        a.destination.key(),
        a.reserve.key(),
        TesoroError::AliasedAccount
    );
    let quote = ledger::cash_out(amount, a.config.settings.cashout_fee_bps, min_received)
        .map_err(core_err)?;
    let program = a.token_program.to_account_info();
    token::burn(
        CpiContext::new(
            program.clone(),
            Burn {
                mint: a.usdo_mint.to_account_info(),
                from: a.source.to_account_info(),
                authority: a.wallet.to_account_info(),
            },
        ),
        amount,
    )?;
    let bump = a.config.authority_bump;
    let seeds = authority_seeds(&bump);
    let signer = &[&seeds[..]];
    let (reserve, authority) = (a.reserve.to_account_info(), a.authority.to_account_info());
    send(
        &program,
        reserve.clone(),
        a.destination.to_account_info(),
        authority.clone(),
        signer,
        quote.received,
    )?;
    if quote.fee > 0 {
        send(
            &program,
            reserve,
            a.fee_account.to_account_info(),
            authority,
            signer,
            quote.fee,
        )?;
    }
    emit!(CashedOut {
        wallet: a.wallet.key(),
        usdo: amount,
        fee: quote.fee,
        received: quote.received,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SweepSurplus<'info> {
    pub admin: Signer<'info>,
    #[account(
        seeds = [V2, CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ TesoroError::Unauthorized
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = config.reserve)]
    pub reserve: Box<Account<'info, TokenAccount>>,
    #[account(address = config.usdo_mint)]
    pub usdo_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = config.fee_account)]
    pub fee_account: Box<Account<'info, TokenAccount>>,
    /// CHECK: the authority PDA; signs for the Reserve.
    #[account(seeds = [V2, AUTHORITY_SEED], bump = config.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Admin: moves only `Reserve − USDO supply` (donations, directly burned USDO) to the fee account.
pub(crate) fn sweep_surplus(ctx: Context<SweepSurplus>) -> Result<()> {
    let a = &ctx.accounts;
    let surplus = a.reserve.amount.saturating_sub(a.usdo_mint.supply);
    require!(surplus > 0, TesoroError::NoSurplus);
    let bump = a.config.authority_bump;
    let seeds = authority_seeds(&bump);
    send(
        &a.token_program.to_account_info(),
        a.reserve.to_account_info(),
        a.fee_account.to_account_info(),
        a.authority.to_account_info(),
        &[&seeds[..]],
        surplus,
    )?;
    emit!(SurplusSwept { amount: surplus });
    Ok(())
}
