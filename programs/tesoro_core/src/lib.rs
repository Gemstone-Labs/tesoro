#![allow(clippy::too_many_arguments)]
// Anchor 0.31 #[program] expands AccountInfo::realloc (deprecated in solana-account-info 2.3+).
#![allow(deprecated)]

//! Tesoro's core program (paid entry, ADR 0017): Players buy Gemas with USDC or USDO, play public
//! Matches that burn both entries and write the winner's TXP on chain, or private Matches whose
//! winner takes both entries, and cash USDO out to USDC. Tournaments are numbered from 1.

use anchor_lang::prelude::*;

pub mod error;
pub mod instructions;
pub mod ledger;
#[cfg(test)]
mod predeploy_layouts;
pub mod registry;
pub mod state;
pub mod util;

pub use instructions::*;
use ledger::Settings;
use state::{AvatarChoice, PayWith};

declare_id!("AR9c426k5531GhYNSvQAz3YhpBvCc5x22YaKCesTAckh");

#[program]
pub mod tesoro_core {
    use super::*;

    // --- Config, Invite gate, sponsor -------------------------------------------------------

    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        settings: Settings,
        kyc_authority: Pubkey,
    ) -> Result<()> {
        admin::initialize_config(ctx, settings, kyc_authority)
    }

    pub fn update_config(
        ctx: Context<UpdateConfig>,
        settings: Settings,
        kyc_authority: Pubkey,
    ) -> Result<()> {
        admin::update_config(ctx, settings, kyc_authority)
    }

    pub fn set_admin(ctx: Context<SetAdmin>, new_admin: Pubkey) -> Result<()> {
        admin::set_admin(ctx, new_admin)
    }

    pub fn set_invite_gate(ctx: Context<SetInviteGate>, required: bool, key: Pubkey) -> Result<()> {
        admin::set_invite_gate(ctx, required, key)
    }

    pub fn init_sponsor(
        ctx: Context<InitSponsor>,
        relayer: Pubkey,
        accounts_cap: u64,
        profiles_cap: u64,
    ) -> Result<()> {
        admin::init_sponsor(ctx, relayer, accounts_cap, profiles_cap)
    }

    pub fn set_sponsor(
        ctx: Context<SetSponsor>,
        relayer: Pubkey,
        paused: bool,
        accounts_cap: u64,
        profiles_cap: u64,
    ) -> Result<()> {
        admin::set_sponsor(ctx, relayer, paused, accounts_cap, profiles_cap)
    }

    // --- Game registry ----------------------------------------------------------------------

    pub fn register_game(ctx: Context<RegisterGame>, settle_authority: Pubkey) -> Result<()> {
        instructions::registry::register_game(ctx, settle_authority)
    }

    pub fn propose_game_change(ctx: Context<ChangeGame>, settle_authority: Pubkey) -> Result<()> {
        instructions::registry::propose_game_change(ctx, settle_authority)
    }

    pub fn apply_game_change(ctx: Context<ChangeGame>) -> Result<()> {
        instructions::registry::apply_game_change(ctx)
    }

    pub fn cancel_game_change(ctx: Context<ChangeGame>) -> Result<()> {
        instructions::registry::cancel_game_change(ctx)
    }

    pub fn list_game(
        ctx: Context<ListGame>,
        listed_until: i64,
        approved_hash: [u8; 32],
    ) -> Result<()> {
        instructions::registry::list_game(ctx, listed_until, approved_hash)
    }

    pub fn refresh_listing(ctx: Context<RefreshListing>) -> Result<()> {
        instructions::registry::refresh_listing(ctx)
    }

    // --- Accounts, Profiles, Protections ----------------------------------------------------

    pub fn create_account(ctx: Context<CreateAccount>) -> Result<()> {
        identity::create_account(ctx)
    }

    pub fn set_profile(ctx: Context<SetProfile>, name: String, avatar: AvatarChoice) -> Result<()> {
        identity::set_profile(ctx, name, avatar)
    }

    pub fn set_name_wallet(ctx: Context<SetNameWallet>) -> Result<()> {
        identity::set_name_wallet(ctx)
    }

    pub fn set_entry_limit(ctx: Context<SetProtection>, gemas: u64) -> Result<()> {
        identity::set_entry_limit(ctx, gemas)
    }

    pub fn set_break(ctx: Context<SetProtection>, days: u16) -> Result<()> {
        identity::set_break(ctx, days)
    }

    pub fn set_self_exclusion(ctx: Context<SetProtection>, months: u16) -> Result<()> {
        identity::set_self_exclusion(ctx, months)
    }

    // --- Gemas and USDO ---------------------------------------------------------------------

    pub fn buy_gemas(
        ctx: Context<BuyGemas>,
        amount: u64,
        max_fee_bps: u16,
        pay_with: PayWith,
    ) -> Result<()> {
        money::buy_gemas(ctx, amount, max_fee_bps, pay_with)
    }

    pub fn cash_out(ctx: Context<CashOut>, amount: u64, min_received: u64) -> Result<()> {
        money::cash_out(ctx, amount, min_received)
    }

    pub fn sweep_surplus(ctx: Context<SweepSurplus>) -> Result<()> {
        money::sweep_surplus(ctx)
    }

    // --- Tournaments ------------------------------------------------------------------------

    pub fn open_tournament(ctx: Context<OpenTournament>, n: u64) -> Result<()> {
        tournament::open_tournament(ctx, n)
    }

    // --- Matches ----------------------------------------------------------------------------

    pub fn open_match(
        ctx: Context<OpenMatch>,
        game: Pubkey,
        entry: u64,
        n: u64,
        private: bool,
        asset: u8,
    ) -> Result<()> {
        matching::open_match(ctx, game, entry, n, private, asset)
    }

    pub fn join_match(
        ctx: Context<JoinMatch>,
        game: Pubkey,
        entry: u64,
        private: bool,
    ) -> Result<()> {
        matching::join_match(ctx, game, entry, private)
    }

    pub fn settle_match<'info>(
        ctx: Context<'_, '_, 'info, 'info, SettleMatch<'info>>,
        result: MatchResult,
    ) -> Result<()> {
        matching::settle_match(ctx, result)
    }

    pub fn refund_match<'info>(
        ctx: Context<'_, '_, 'info, 'info, RefundMatch<'info>>,
    ) -> Result<()> {
        matching::refund_match(ctx)
    }

    pub fn close_match(ctx: Context<CloseMatch>) -> Result<()> {
        matching::close_match(ctx)
    }

    pub fn close_receipt(ctx: Context<CloseReceipt>) -> Result<()> {
        matching::close_receipt(ctx)
    }

    pub fn extend_match_deadline(
        ctx: Context<ExtendMatchDeadline>,
        new_deadline: i64,
    ) -> Result<()> {
        matching::extend_match_deadline(ctx, new_deadline)
    }

    pub fn close_pair(ctx: Context<ClosePair>) -> Result<()> {
        matching::close_pair(ctx)
    }

    // --- Many-seat Matches (Railcar) --------------------------------------------------------

    pub fn open_many_seat_match(
        ctx: Context<OpenManySeatMatch>,
        entry: u64,
        n: u64,
        min_seats: u8,
        max_seats: u8,
        asset: u8,
    ) -> Result<()> {
        many_seat::open_many_seat_match(ctx, entry, n, min_seats, max_seats, asset)
    }

    pub fn join_many_seat_match(
        ctx: Context<JoinManySeatMatch>,
        page: u8,
        entry: u64,
    ) -> Result<()> {
        many_seat::join_many_seat_match(ctx, page, entry)
    }

    pub fn step_off_many_seat_match(ctx: Context<StepOffManySeatMatch>, seat: u8) -> Result<()> {
        many_seat::step_off_many_seat_match(ctx, seat)
    }

    pub fn depart_many_seat_match(ctx: Context<DepartManySeatMatch>) -> Result<()> {
        many_seat::depart_many_seat_match(ctx)
    }

    pub fn settle_many_seat_match<'info>(
        ctx: Context<'_, '_, 'info, 'info, SettleManySeatMatch<'info>>,
        result: ManySeatResult,
    ) -> Result<()> {
        many_seat::settle_many_seat_match(ctx, result)
    }

    pub fn refund_many_seat_match(ctx: Context<RefundManySeatMatch>) -> Result<()> {
        many_seat::refund_many_seat_match(ctx)
    }

    pub fn refund_many_seat_page<'info>(
        ctx: Context<'_, '_, 'info, 'info, RefundManySeatPage<'info>>,
        page: u8,
    ) -> Result<()> {
        many_seat::refund_many_seat_page(ctx, page)
    }

    pub fn close_many_seat_match(ctx: Context<CloseManySeatMatch>) -> Result<()> {
        many_seat::close_many_seat_match(ctx)
    }

    pub fn close_seat_page(ctx: Context<CloseSeatPage>, page: u8) -> Result<()> {
        many_seat::close_seat_page(ctx, page)
    }

    pub fn close_seat_mark(ctx: Context<CloseSeatMark>) -> Result<()> {
        many_seat::close_seat_mark(ctx)
    }
}
