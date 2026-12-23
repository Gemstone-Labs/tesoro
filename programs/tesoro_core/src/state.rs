//! Accounts and events of `tesoro_core` (spec "Units and accounts").
//!
//! Every PDA seed starts with [`V2`], and every Match and Tournament stores [`RULES_VERSION`], so
//! this program at its old id never reads an account of the old economy as a new one.

use crate::ledger::{self, lifecycle::MatchRecord, Build, PrizeRulesData, Settings};
use anchor_lang::prelude::*;

/// First seed of every PDA of this program.
pub const V2: &[u8] = b"v2";
/// Stored in every Match and Tournament.
pub const RULES_VERSION: u16 = 2;

pub const CONFIG_SEED: &[u8] = b"config";
pub const ACCOUNT_SEED: &[u8] = b"account";
pub const MATCH_SEED: &[u8] = b"match";
pub const RECEIPT_SEED: &[u8] = ledger::lifecycle::RECEIPT_SEED;
pub const GAME_SEED: &[u8] = b"game";
/// Matches one opener-to-joiner pair may start in a window: `["v2", "pair", opener, joiner]`.
pub const PAIR_SEED: &[u8] = b"pair";
pub const INVITE_GATE_SEED: &[u8] = b"invite_gate";
pub const PROFILE_SEED: &[u8] = b"profile";
pub const PROTECTIONS_SEED: &[u8] = b"protections";
pub const SPONSOR_SEED: &[u8] = b"sponsor";
/// The PDA that owns the Reserve, every Pool and the Rollover, and mints USDO.
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const USDO_MINT_SEED: &[u8] = b"usdo";
pub const RESERVE_SEED: &[u8] = b"reserve";
pub const ROLLOVER_SEED: &[u8] = b"rollover";
pub const POOL_SEED: &[u8] = b"pool";
pub const TOURNAMENT_SEED: &[u8] = b"tournament";
pub const SHARD_SEED: &[u8] = b"tshard";
pub const TXP_SEED: &[u8] = b"txp";
/// One per person per Tournament who claimed a big prize: `["v2", "kyc", n, nullifier]`.
pub const KYC_SEED: &[u8] = b"kyc";
/// Names a draw request: `["drawreq", tournament, nonce]` (an address only; never created).
pub const DRAW_REQUEST_SEED: &[u8] = b"drawreq";
/// The PDA an immutable Game program signs registration changes with: `["tesoro-register"]` of the
/// Game program (not of this program, so not under `v2`).
pub const REGISTER_SEED: &[u8] = b"tesoro-register";
pub const SEAT_PAGE_SEED: &[u8] = b"seat_page";
pub const SEAT_SEED: &[u8] = b"seat";

/// Anchor's discriminator length.
pub const DISC: usize = 8;

/// The program's singletons, by address.
pub fn pda(seeds: &[&[u8]]) -> Pubkey {
    let mut all: Vec<&[u8]> = Vec::with_capacity(seeds.len().saturating_add(1));
    all.push(V2);
    all.extend_from_slice(seeds);
    Pubkey::find_program_address(&all, &crate::ID).0
}

pub fn authority_pda() -> Pubkey {
    pda(&[AUTHORITY_SEED])
}

pub fn account_pda(wallet: &Pubkey) -> Pubkey {
    pda(&[ACCOUNT_SEED, wallet.as_ref()])
}

pub fn tournament_pda(n: u64) -> Pubkey {
    pda(&[TOURNAMENT_SEED, &n.to_le_bytes()])
}

pub fn pool_pda(n: u64) -> Pubkey {
    pda(&[POOL_SEED, &n.to_le_bytes()])
}

pub fn txp_record_pda(n: u64, account: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[V2, TXP_SEED, &n.to_le_bytes(), account.as_ref()],
        &crate::ID,
    )
}

pub fn shard_pda(n: u64, k: u8) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[V2, SHARD_SEED, &n.to_le_bytes(), &[k]], &crate::ID)
}

/// The settlement receipt of the Match (or car) `m`.
pub fn settlement_receipt_pda(m: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[V2, RECEIPT_SEED, m.as_ref()], &crate::ID)
}

/// Seat page `page` of the many-seat Match `car`.
pub fn seat_page_pda(car: &Pubkey, page: u8) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[V2, SEAT_PAGE_SEED, car.as_ref(), &[page]], &crate::ID)
}

/// The seat mark of `account` in the many-seat Match `car`.
pub fn seat_mark_pda(car: &Pubkey, account: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[V2, SEAT_SEED, car.as_ref(), account.as_ref()], &crate::ID)
}

pub fn protections_pda(account: &Pubkey) -> Pubkey {
    pda(&[PROTECTIONS_SEED, account.as_ref()])
}

#[account]
pub struct Config {
    pub bump: u8,
    pub admin: Pubkey,
    pub rules_version: u16,
    /// The pinned money accounts. Each instruction checks the accounts it is given against these.
    pub usdc_mint: Pubkey,
    pub usdo_mint: Pubkey,
    /// USDC held against every USDO: `["v2", "reserve"]`, owned by the authority PDA.
    pub reserve: Pubkey,
    /// USDO carried to the next draw: `["v2", "rollover"]`, owned by the authority PDA.
    pub rollover: Pubkey,
    /// Tesoro's USDC account for the Purchase and Cash-out Fees (not owned by the program).
    pub fee_account: Pubkey,
    pub authority_bump: u8,
    pub settings: Settings,
    /// Co-signs big-prize claims after the ID check (ticket 03).
    pub kyc_authority: Pubkey,
    /// The highest Tournament number opened (zero: none yet).
    pub latest_tournament: u64,
    /// The draw's backup randomness for Tournaments opened from now on (ticket 08).
    pub backup_vrf: BackupVrf,
}

impl Config {
    pub const SPACE: usize = DISC + 1 + 32 + 2 + 5 * 32 + 1 + Settings::SPACE + 32 + 8 + 1;
}

/// The draw's backup randomness provider. What each value means (program, layouts, windows) is
/// fixed under [`RULES_VERSION`]: a different meaning is a new value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub enum BackupVrf {
    /// MagicBlock VRF alone.
    #[default]
    None,
    /// ORAO VRF classic after MagicBlock's first hour (`crate::orao`).
    Orao,
}

/// Who the latest draw request went to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub enum AskedFrom {
    /// No request yet.
    #[default]
    Nobody,
    MagicBlock,
    /// ORAO: the candidate is `orao_request` for `orao_seed`.
    Orao,
}

/// The Invite gate: while `required`, `create_account` needs `key` as an extra signer.
#[account]
pub struct InviteGate {
    pub bump: u8,
    pub required: bool,
    pub key: Pubkey,
}

impl InviteGate {
    pub const SPACE: usize = DISC + 1 + 1 + 32;
}

/// Wait between proposing a change to a Game's record and applying it.
pub const GAME_CHANGE_DELAY_SECS: i64 = 7 * 24 * 60 * 60;

/// One Game. Registered once by whoever controls its program (see `registry`); its settle
/// authority is changed only by that same control, after `GAME_CHANGE_DELAY_SECS`. Listing is
/// written by the admin: only a Listed Game, at the build the admin approved, offers public Matches.
///
/// `approved_slot`, `approved_hash` and `listing_epoch` are the **recorded build**: the deploy
/// slot, code hash and build number of the program as it was last hashed on chain, by the admin's
/// `list_game` or by anyone's `refresh_listing`. The serialized names predate `refresh_listing`
/// recording builds the admin never approved; read them through `build_slot`, `build_hash` and
/// `build_number`. A build the admin did not approve is never listed: recording one sets
/// `listed_until` to zero.
#[account]
pub struct GameRecord {
    pub bump: u8,
    pub game: Pubkey,
    /// Only this key may settle the Game's Matches (a PDA of the Game program).
    pub settle_authority: Pubkey,
    /// Unix time a proposed change was made; zero while none is waiting.
    pub pending_at: i64,
    pub pending_by: Pubkey,
    pub pending_settle_authority: Pubkey,
    /// The Game counts as listed until this unix time (admin). Zero: never listed.
    pub listed_until: i64,
    /// The recorded build's deploy slot.
    pub approved_slot: u64,
    /// SHA-256 of the recorded build's executable bytes without trailing zeros.
    pub approved_hash: [u8; 32],
    /// The recorded build's number: goes up by one each time a different hash is recorded. Zero:
    /// no build recorded yet.
    pub listing_epoch: u32,
}

impl GameRecord {
    pub const SPACE: usize = DISC + 1 + 32 + 32 + 8 + 32 + 32 + 8 + 8 + 32 + 4;

    pub fn build_slot(&self) -> u64 {
        self.approved_slot
    }

    pub fn build_hash(&self) -> &[u8; 32] {
        &self.approved_hash
    }

    pub fn build_number(&self) -> u32 {
        self.listing_epoch
    }

    /// The recorded build is the program at `current_slot`: it was hashed at that deploy slot.
    pub fn build_recorded_at(&self, current_slot: u64) -> bool {
        self.listing_epoch > 0 && current_slot == self.approved_slot
    }

    /// Records the program hashed just now (`hash`, at deploy slot `slot`); a hash other than the
    /// recorded one is a new build, which gets the next number and is not listed.
    pub fn record_build(&mut self, slot: u64, hash: [u8; 32]) -> Option<()> {
        if self.listing_epoch == 0 || self.approved_hash != hash {
            self.listing_epoch = self.listing_epoch.checked_add(1)?;
            self.listed_until = 0;
        }
        self.approved_slot = slot;
        self.approved_hash = hash;
        Some(())
    }

    /// Listed right now, for the deploy slot the loader reports (`None`: it could not be read).
    pub fn is_listed(&self, now: i64, deploy_slot: Option<u64>) -> bool {
        self.listed_until > now && deploy_slot.is_some_and(|slot| self.build_recorded_at(slot))
    }

    /// What is known about the program compared with the build a Match opened under, at deploy
    /// slot `opened_slot` and build number `opened_number`. `current_slot` is what the loader
    /// reports now (`None`: no readable program, which only its authority can cause).
    pub fn build_since(
        &self,
        opened_slot: u64,
        opened_number: u32,
        current_slot: Option<u64>,
    ) -> Build {
        match current_slot {
            // Nothing was deployed or extended since the Match opened.
            Some(slot) if slot == opened_slot => Build::Same,
            Some(slot) if self.build_recorded_at(slot) => {
                if self.listing_epoch == opened_number {
                    Build::Same
                } else {
                    Build::Changed
                }
            }
            Some(_) => Build::NotRecorded,
            None if opened_slot == 0 => Build::Same,
            None => Build::Changed,
        }
    }
}

/// How many Matches one opener-to-joiner pair has started in the current window.
#[account]
pub struct PairState {
    pub bump: u8,
    /// Who paid the record's rent; `close_pair` returns it there.
    pub payer: Pubkey,
    pub window_start: i64,
    pub count: u16,
    pub opener: Pubkey,
    pub joiner: Pubkey,
}

pub const MAX_PAIR_MATCHES: u16 = 20;
pub const PAIR_WINDOW_SECS: i64 = 24 * 60 * 60;

impl PairState {
    pub const SPACE: usize = DISC + 1 + 32 + 8 + 2 + 32 + 32;

    /// Counts one more Match started at `now`; `false` when the pair is at its limit for the window.
    pub fn record(&mut self, now: i64) -> bool {
        if now >= self.window_start.saturating_add(PAIR_WINDOW_SECS) {
            self.window_start = now;
            self.count = 0;
        }
        match self.count.checked_add(1) {
            Some(count) if count <= MAX_PAIR_MATCHES => {
                self.count = count;
                true
            }
            _ => false,
        }
    }
}

/// The most Matches one Account may have open at once (Open or Active, until closed by a settle or
/// refund).
pub const MAX_OPEN_MATCHES: u32 = 8;

/// A Player. `["v2", "account", wallet]`. Gemas are a balance here, in base units (no mint and no
/// transfer instruction). They move only by purchase, entry, refund and private win.
#[account]
pub struct TesoroAccount {
    pub bump: u8,
    /// The wallet the Account belongs to; prizes go to its USDO account.
    pub authority: Pubkey,
    pub gemas: u64,
    /// The id of the Account's next Match: only goes up, so a Match id is never reused.
    pub next_match: u64,
    pub open_matches: u32,
}

impl TesoroAccount {
    pub const SPACE: usize = DISC + 1 + 32 + 8 + 8 + 4;
}

/// A head-to-head Match: `["v2", "match", opener Account, n]`. Gemas entered sit here (as the
/// record's entries) until the Match closes.
#[account]
pub struct MatchState {
    pub bump: u8,
    pub rules_version: u16,
    pub inner: MatchRecord,
    /// `GameRecord.listing_epoch` when the Match opened.
    pub listing_epoch: u32,
    /// Who paid the rent of this account; it goes back there when the Match is closed.
    pub payer: Pubkey,
    /// The one Account that may join (a Challenge for a chosen opponent); `None`: anyone. Last, so
    /// no earlier offset moved when it was added.
    pub opponent: Option<Pubkey>,
}

impl MatchState {
    pub const SPACE: usize = DISC + 1 + 2 + MatchRecord::SPACE + 4 + 32 + 33;
}

/// A many-seat Match (a Railcar car) at `["v2", "match", opener Account, n]`, the address shape of
/// a head-to-head Match; its seats are in `SeatPage`s. Read in place (zero-copy) by core and by
/// the Game.
#[account(zero_copy)]
pub struct ManySeatMatch {
    pub bump: u8,
    /// `RULES_VERSION` (little endian).
    pub rules_version: [u8; 2],
    /// `GameRecord.listing_epoch` when the car opened (little endian).
    pub listing_epoch: [u8; 4],
    /// The canonical bump of the car's `SettlementReceipt`, found once at open so the result's
    /// cost does not depend on it.
    pub receipt_bump: u8,
    /// Who paid the rent of this account; it goes back there when the car is closed.
    pub payer: [u8; 32],
    pub inner: ledger::many_seat::ManySeatRecord,
}

impl ManySeatMatch {
    pub const SPACE: usize = DISC + 1 + 2 + 4 + 1 + 32 + ledger::many_seat::ManySeatRecord::LEN;

    pub fn listing_epoch(&self) -> u32 {
        u32::from_le_bytes(self.listing_epoch)
    }
}

/// Ten seats of a many-seat Match: `["v2", "seat_page", match, page]`. Created by the join that
/// needs it, in order; closed once the car is finished, the rent back to `payer`.
#[account(zero_copy)]
pub struct SeatPage {
    pub match_key: [u8; 32],
    pub payer: [u8; 32],
    pub bump: u8,
    pub index: u8,
    pub reserved: [u8; 6],
    pub seats: [ledger::many_seat::Seat; ledger::many_seat::SEATS_PER_PAGE],
}

impl SeatPage {
    pub const SPACE: usize =
        DISC + 72 + ledger::many_seat::Seat::LEN * ledger::many_seat::SEATS_PER_PAGE;
}

/// An Account's seat in a many-seat Match: `["v2", "seat", match, account]`. Its existence keeps
/// an Account to one seat per car, so a car's TXP budget counts distinct Players. Closed at a
/// step-off, or by anyone once the car is finished; the rent goes back to `payer`.
#[account]
pub struct SeatMark {
    pub bump: u8,
    pub match_key: Pubkey,
    pub account: Pubkey,
    pub seat: u8,
    pub payer: Pubkey,
}

impl SeatMark {
    pub const SPACE: usize = DISC + 1 + 32 + 32 + 1 + 32;
}

/// Written when a Match closes: `["v2", "settled", match]`. Games read `receipt.at` before reusing
/// a table. Refundable to whoever paid it after `RECEIPT_KEEP_SECS`.
#[account]
pub struct SettlementReceipt {
    pub bump: u8,
    pub match_key: Pubkey,
    pub payer: Pubkey,
    pub receipt: ledger::lifecycle::Receipt,
}

impl SettlementReceipt {
    pub const SPACE: usize = DISC + 1 + 32 + 32 + 40 + 2 + 8;
}

/// What a Tournament snapshots of Config when it opens: its rules never change afterwards.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub struct TournamentRules {
    pub prize_rules: PrizeRulesData,
    pub max_payout_per_txp: u64,
    pub seal_grace_secs: i64,
    pub review_secs: i64,
    pub claim_secs: i64,
}

impl TournamentRules {
    pub const SPACE: usize = PrizeRulesData::SPACE + 8 * 4;

    pub fn of(s: &Settings) -> Self {
        Self {
            prize_rules: s.prize_rules,
            max_payout_per_txp: s.max_payout_per_txp,
            seal_grace_secs: s.seal_grace_secs,
            review_secs: s.review_secs,
            claim_secs: s.claim_secs,
        }
    }
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, AnchorSerialize, AnchorDeserialize,
)]
pub enum TournamentStage {
    /// Purchases fill the Pool until `end`; settles add TXP until `end + seal_grace_secs`; then
    /// `seal` lays the records end to end.
    Running,
    /// Sealing finished: `total_txp` is final. Review runs for `review_secs` from `sealed_at`.
    Sealed,
    /// The prize money is frozen and planned; one VRF request is outstanding.
    Drawing,
    /// The randomness is in: big prizes resolve and are claimed, small prizes are paid, until
    /// `drawn_at + claim_secs`.
    Drawn,
    /// Everything unpaid went to the Rollover.
    RolledOver,
    /// The Pool is closed; the account stays as a tombstone.
    Closed,
}

/// What a Tournament pays, fixed when the draw is requested (`tournament_rules::plan::PrizePlan`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub struct PlanData {
    pub grand: u64,
    pub big_each: u64,
    pub big_count: u8,
    pub small_prize: u64,
    pub small_count: u32,
    pub remainder: u64,
}

impl PlanData {
    pub const SPACE: usize = 8 + 8 + 1 + 8 + 4 + 8;

    pub fn plan(&self) -> tournament_rules::plan::PrizePlan {
        tournament_rules::plan::PrizePlan {
            grand: self.grand,
            big_each: self.big_each,
            big_count: self.big_count,
            small_prize: self.small_prize,
            small_count: self.small_count,
            remainder: self.remainder,
        }
    }

    /// Every prize the plan promises: what the Pool holds after the draw is requested.
    pub fn promised(&self) -> Option<u64> {
        self.big_each
            .checked_mul(u64::from(self.big_count))?
            .checked_add(self.grand)?
            .checked_add(self.small_prize.checked_mul(u64::from(self.small_count))?)
    }

    /// Big prize `i`: 0 is the grand prize, 1..=big_count the others.
    pub fn big_amount(&self, i: u8) -> u64 {
        match i {
            0 => self.grand,
            i if i <= self.big_count => self.big_each,
            _ => 0,
        }
    }
}

impl From<tournament_rules::plan::PrizePlan> for PlanData {
    fn from(p: tournament_rules::plan::PrizePlan) -> Self {
        Self {
            grand: p.grand,
            big_each: p.big_each,
            big_count: p.big_count,
            small_prize: p.small_prize,
            small_count: p.small_count,
            remainder: p.remainder,
        }
    }
}

/// The most big prizes (grand included) and small prizes a Tournament tracks.
pub const BIG_PRIZES: usize = 1 + tournament_rules::plan::MAX_BIG_PRIZES as usize;
pub const SMALL_PRIZE_BYTES: usize = tournament_rules::plan::MAX_SMALL_PRIZES as usize / 8;

/// One flag per big prize (grand prize 0, then 1..=10).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, AnchorSerialize, AnchorDeserialize)]
pub struct BigPrizeFlags(pub u16);

const _: () = assert!(BIG_PRIZES <= u16::BITS as usize);

impl BigPrizeFlags {
    pub fn has(&self, prize: u8) -> bool {
        1u16.checked_shl(u32::from(prize))
            .is_some_and(|b| self.0 & b != 0)
    }

    pub fn set(&mut self, prize: u8) {
        if let Some(b) = 1u16.checked_shl(u32::from(prize)) {
            self.0 |= b;
        }
    }
}

/// One Tournament: `["v2", "tournament", n]`. Never closed for good: a closed Tournament keeps a
/// tombstone, so its number can never be opened again.
#[account]
pub struct Tournament {
    pub bump: u8,
    pub rules_version: u16,
    pub n: u64,
    pub start: i64,
    pub end: i64,
    pub rules: TournamentRules,
    pub stage: TournamentStage,
    /// The Pool's bump (`["v2", "pool", n]`).
    pub pool_bump: u8,
    /// Every record's TXP, set when sealing ends (settles write only records and shards, so the
    /// Tournament is never a hot account).
    pub total_txp: u64,
    /// Who opened it: the Pool's rent goes back there when the Tournament closes.
    pub payer: Pubkey,
    /// Where the next sealed record starts.
    pub seal_cursor: u64,
    pub sealed_at: i64,
    /// The prize money the draw froze (Pool and Rollover under the Payout cap).
    pub frozen: u64,
    pub plan: PlanData,
    /// The backup snapshotted when the Tournament opened.
    pub backup_vrf: BackupVrf,
    /// When the draw froze: the answer windows count from here (`tournament_rules::draw`).
    pub draw_from: i64,
    /// The latest request: who it went to, its window (MagicBlock's nonce), the unix time its
    /// window ends (a MagicBlock answer counts only before it), and whether it is unanswered.
    pub req_asked: AskedFrom,
    pub req_window: u64,
    pub req_end: i64,
    pub req_pending: bool,
    /// The latest ORAO candidate: its seed and ORAO's request account for it.
    pub orao_seed: [u8; 32],
    pub orao_request: Pubkey,
    pub randomness: [u8; 32],
    pub drawn_at: i64,
    /// Big prizes resolve in order: the next one to resolve.
    pub big_resolved: u8,
    /// The TesoroAccount each resolved big prize went to (default key: none).
    pub big_winners: [Pubkey; BIG_PRIZES],
    /// Big prizes that go to the Rollover (repeat Account, excluded record, voided, no money).
    pub big_to_rollover: BigPrizeFlags,
    /// Big prizes claimed.
    pub big_paid: BigPrizeFlags,
    /// Bit `k`: small prize `k` was paid (to its winner, or to the Rollover for an excluded record).
    pub small_done: [u8; SMALL_PRIZE_BYTES],
    /// Running SHA-256 of the TXP allocations in seal order. Final before review.
    pub records_digest: [u8; 32],
}

impl Tournament {
    pub const SPACE: usize = DISC
        + 1
        + 2
        + 8
        + 8
        + 8
        + TournamentRules::SPACE
        + 1
        + 1
        + 8
        + 32
        + 8
        + 8
        + 8
        + PlanData::SPACE
        + 1
        + 8
        + 1
        + 8
        + 8
        + 1
        + 32
        + 32
        + 32
        + 8
        + 1
        + 32 * BIG_PRIZES
        + 2
        + 2
        + SMALL_PRIZE_BYTES
        + 32;

    /// When sealing may begin: no settle adds TXP from then on.
    pub fn seal_from(&self) -> i64 {
        self.end.saturating_add(self.rules.seal_grace_secs)
    }

    pub fn review_until(&self) -> i64 {
        self.sealed_at.saturating_add(self.rules.review_secs)
    }

    pub fn claim_until(&self) -> i64 {
        self.drawn_at.saturating_add(self.rules.claim_secs)
    }

    /// The address that names request `nonce`.
    pub fn request_marker(tournament: &Pubkey, nonce: u64) -> Pubkey {
        Pubkey::find_program_address(
            &[DRAW_REQUEST_SEED, tournament.as_ref(), &nonce.to_le_bytes()],
            &crate::ID,
        )
        .0
    }

    /// Big prize `prize` is resolved to a winner and not yet paid or sent to the Rollover.
    pub fn big_claimable(&self, prize: u8) -> bool {
        prize < self.big_resolved && !self.big_to_rollover.has(prize) && !self.big_paid.has(prize)
    }

    pub fn small_is_done(&self, k: u32) -> bool {
        let k = k as usize;
        self.small_done
            .get(k / 8)
            .is_some_and(|b| b & (1 << (k % 8)) != 0)
    }

    pub fn mark_small_done(&mut self, k: u32) {
        let k = k as usize;
        if let Some(b) = self.small_done.get_mut(k / 8) {
            *b |= 1 << (k % 8);
        }
    }

    pub fn window(&self) -> ledger::Window {
        ledger::Window {
            n: self.n,
            start: self.start,
            end: self.end,
            seal_grace_secs: self.rules.seal_grace_secs,
        }
    }
}

/// A Tournament's leading fields: all a settle reads, decoded without the draw state behind them.
#[derive(AnchorDeserialize)]
pub struct TournamentHead {
    pub bump: u8,
    pub rules_version: u16,
    pub n: u64,
    pub start: i64,
    pub end: i64,
    pub rules: TournamentRules,
}

impl TournamentHead {
    pub fn window(&self) -> ledger::Window {
        ledger::Window {
            n: self.n,
            start: self.start,
            end: self.end,
            seal_grace_secs: self.rules.seal_grace_secs,
        }
    }
}

/// One of 16 per-Tournament counters: `["v2", "tshard", n, k]`. Sealing finishes when every shard
/// has sealed as many records as it created.
#[account]
pub struct TxpShard {
    pub bump: u8,
    pub n: u64,
    pub index: u8,
    pub records: u64,
    pub total_txp: u64,
    pub sealed: u64,
    /// Who paid the rent; it goes back when the Tournament closes.
    pub payer: Pubkey,
}

impl TxpShard {
    pub const SPACE: usize = DISC + 1 + 8 + 1 + 8 + 8 + 8 + 32;
}

/// An Account's TXP in one Tournament: `["v2", "txp", n, account]`, created by the first settle that
/// gives the Account TXP in Tournament `n`, written only by settles.
#[account]
pub struct TxpRecord {
    pub bump: u8,
    pub n: u64,
    /// The `TesoroAccount` (not the wallet).
    pub account: Pubkey,
    pub txp: u64,
    /// Where sealing laid this record on the line (`sealed_start .. sealed_start + txp`).
    pub sealed_start: u64,
    pub sealed: bool,
    pub excluded: bool,
    /// Who paid the rent (the settle's payer); `close_record` returns it there.
    pub payer: Pubkey,
}

impl TxpRecord {
    pub const SPACE: usize = DISC + 1 + 8 + 32 + 8 + 8 + 1 + 1 + 32;

    /// Whether the sealed record holds point `t` of the line: `start <= t < start + txp`.
    pub fn covers(&self, t: u64) -> bool {
        self.sealed
            && t.checked_sub(self.sealed_start)
                .is_some_and(|offset| offset < self.txp)
    }
}

/// A person (identity nullifier from the ID check) claimed a big prize of Tournament `n`; a second
/// claim by the same person in the same Tournament fails on creating this account.
#[account]
pub struct KycClaim {
    pub bump: u8,
    pub n: u64,
    pub prize: u8,
    pub account: Pubkey,
}

impl KycClaim {
    pub const SPACE: usize = DISC + 1 + 8 + 1 + 32;
}

/// Pays rent the program sponsors for Players: their Account and Profile (never refunded), capped.
#[account]
pub struct SponsorState {
    pub bump: u8,
    /// Only this key's payments are repaid.
    pub relayer: Pubkey,
    /// While set, nothing is sponsored.
    pub paused: bool,
    pub accounts_cap: u64,
    pub accounts_spent: u64,
    pub profiles_cap: u64,
    pub profiles_spent: u64,
}

impl SponsorState {
    pub const SPACE: usize = DISC + 1 + 32 + 1 + 4 * 8;
}

/// A Player's Protections: `["v2", "protections", account]`, created by the first Protection the
/// Player sets. No account means no Protection is in force.
#[account]
pub struct ProtectionsState {
    pub bump: u8,
    pub account: Pubkey,
    pub inner: ledger::Protections,
}

impl ProtectionsState {
    pub const SPACE: usize = DISC + 1 + 32 + ledger::Protections::SPACE;
}

/// Number of animal-head avatars the app ships. `AvatarChoice::Animal(i)` takes `i` in
/// `0..AVATAR_COUNT`.
pub const AVATAR_COUNT: u8 = 12;
pub const PROFILE_NAME_MIN: usize = 3;
pub const PROFILE_NAME_MAX: usize = 20;

/// Which picture a Player shows.
#[derive(Clone, Copy, PartialEq, Eq, Debug, AnchorSerialize, AnchorDeserialize)]
pub enum AvatarChoice {
    Default,
    NameService,
    Animal(u8),
}

/// A Player's chosen display name and picture: `["v2", "profile", account]`.
#[account]
pub struct Profile {
    pub bump: u8,
    pub account: Pubkey,
    pub name_len: u8,
    pub name: [u8; PROFILE_NAME_MAX],
    pub avatar: AvatarChoice,
    /// A Solana wallet that co-signed `set_name_wallet`: its primary .sol name shows.
    pub name_wallet: Pubkey,
}

impl Profile {
    pub const SPACE: usize = DISC + 1 + 32 + 1 + PROFILE_NAME_MAX + 2 + 32;

    /// 3 to 20 characters from letters, digits, space, `.`, `_`, `-`; no leading or trailing space.
    pub fn name_is_valid(name: &[u8]) -> bool {
        (PROFILE_NAME_MIN..=PROFILE_NAME_MAX).contains(&name.len())
            && name.first() != Some(&b' ')
            && name.last() != Some(&b' ')
            && name
                .iter()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b' ' | b'.' | b'_' | b'-'))
    }

    pub fn avatar_is_valid(avatar: AvatarChoice) -> bool {
        !matches!(avatar, AvatarChoice::Animal(i) if i >= AVATAR_COUNT)
    }
}

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Debug, AnchorSerialize, AnchorDeserialize)]
pub enum PayWith {
    Usdc,
    Usdo,
}

#[event]
pub struct GemasBought {
    pub account: Pubkey,
    pub wallet: Pubkey,
    pub gemas: u64,
    pub pay_with: PayWith,
    /// The Purchase Fee in USDC sent to the fee account.
    pub fee: u64,
    /// USDO that went into the Pool.
    pub to_pool: u64,
    pub tournament: u64,
}

#[event]
pub struct CashedOut {
    pub wallet: Pubkey,
    pub usdo: u64,
    pub fee: u64,
    pub received: u64,
}

#[event]
pub struct SurplusSwept {
    pub amount: u64,
}

#[event]
pub struct TournamentOpened {
    pub n: u64,
    pub start: i64,
    pub end: i64,
}

#[event]
pub struct TournamentSealed {
    pub n: u64,
    pub total_txp: u64,
    pub records_digest: [u8; 32],
}

#[event]
pub struct RecordExcluded {
    pub n: u64,
    pub account: Pubkey,
}

/// The prize money is frozen and planned. `nonce` is the VRF request (none when nothing is drawn).
#[event]
pub struct DrawRequested {
    pub n: u64,
    pub frozen: u64,
    pub promised: u64,
}

/// The draw's request for `window` went to `provider` (ORAO: `orao_request` is its account).
#[event]
pub struct DrawAsked {
    pub n: u64,
    pub window: u64,
    pub provider: AskedFrom,
}

#[event]
pub struct TournamentDrawn {
    pub n: u64,
    pub randomness: [u8; 32],
}

/// Big prize `prize` (0 grand) landed on `point`, covered by `account`'s record. `won` false: it
/// goes to the Rollover (already a big winner, excluded, or no money).
#[event]
pub struct BigPrizeResolved {
    pub n: u64,
    pub prize: u8,
    pub point: Option<u64>,
    pub account: Option<Pubkey>,
    pub won: bool,
}

#[event]
pub struct BigPrizeClaimed {
    pub n: u64,
    pub prize: u8,
    pub account: Pubkey,
    pub wallet: Pubkey,
    pub amount: u64,
}

#[event]
pub struct BigPrizeVoided {
    pub n: u64,
    pub prize: u8,
}

/// Small prize `prize` landed on `point` in `account`'s record. `to_rollover`: the record was excluded.
#[event]
pub struct SmallPrizePaid {
    pub n: u64,
    pub prize: u32,
    pub point: u64,
    pub account: Pubkey,
    pub amount: u64,
    pub to_rollover: bool,
}

#[event]
pub struct TournamentRolledOver {
    pub n: u64,
    pub amount: u64,
}

/// A Match closed (settled or refunded). `kind`: 0 win, 1 no-show, 2 draw, 3 cancelled,
/// 4 abandoned, 5 game upgraded, 6 refunded by the Game. `winner` 255: none.
#[event]
pub struct MatchClosed {
    pub opener: Pubkey,
    pub n: u64,
    pub game: Pubkey,
    pub kind: u8,
    pub winner: u8,
    pub entry: u64,
    pub private: bool,
    pub asset: u8,
    pub a_player: Pubkey,
    pub b_player: Pubkey,
    pub opened_at: i64,
    pub ts: i64,
}

/// A decisive Match: who won what. `txp` and `tournament` are zero for a private Match.
#[event]
pub struct MatchWon {
    pub opener: Pubkey,
    pub n: u64,
    pub game: Pubkey,
    pub entry: u64,
    pub player: Pubkey,
    pub loser: Pubkey,
    pub private: bool,
    /// Gemas credited to the winner (both entries in a private Match, zero in a public one).
    pub gemas: u64,
    pub txp: u64,
    pub tournament: u64,
    pub asset: u8,
    pub opened_at: i64,
    pub ts: i64,
}

#[event]
pub struct ManySeatOpened {
    pub car: Pubkey,
    pub opener: Pubkey,
    pub n: u64,
    pub game: Pubkey,
    pub entry: u64,
    pub min_seats: u8,
    pub max_seats: u8,
}

#[event]
pub struct SeatTaken {
    pub car: Pubkey,
    pub seat: u8,
    pub player: Pubkey,
    pub signer: Pubkey,
}

#[event]
pub struct SeatSteppedOff {
    pub car: Pubkey,
    pub seat: u8,
    pub player: Pubkey,
    pub gemas: u64,
}

#[event]
pub struct ManySeatDeparted {
    pub car: Pubkey,
    pub aboard: u8,
    pub tournament: u64,
}

/// One placed seat of a ride and the TXP it earned.
#[derive(Clone, Copy, PartialEq, Eq, Debug, AnchorSerialize, AnchorDeserialize)]
pub struct PlacedSeat {
    pub seat: u8,
    pub player: Pubkey,
    pub txp: u64,
}

/// A car's outcome is final: `places` (last off first) for a placed ride, empty for a refund
/// (`kind`, as `MatchClosed.kind`), whose seats are then paid back page by page.
#[event]
pub struct ManySeatSettled {
    pub car: Pubkey,
    pub opener: Pubkey,
    pub n: u64,
    pub game: Pubkey,
    pub entry: u64,
    pub aboard: u8,
    pub kind: u8,
    pub tournament: u64,
    pub places: Vec<PlacedSeat>,
    pub ts: i64,
}

#[event]
pub struct SeatRefunded {
    pub car: Pubkey,
    pub seat: u8,
    pub player: Pubkey,
    pub gemas: u64,
}

#[event]
pub struct BreakSet {
    pub account: Pubkey,
    pub until: i64,
}

#[event]
pub struct SelfExclusionSet {
    pub account: Pubkey,
    pub until: i64,
}

#[event]
pub struct EntryLimitSet {
    pub account: Pubkey,
    pub gemas: u64,
    pub pending_gemas: u64,
    pub pending_at: i64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ledger::lifecycle::{MatchId, MatchMeta, Outcome, Party, Terms};

    #[test]
    fn profile_names() {
        for ok in ["abc", "Ana Maria", "a.b_c-d", "x".repeat(20).as_str()] {
            assert!(Profile::name_is_valid(ok.as_bytes()), "{ok}");
        }
        for bad in ["", "ab", " abc", "abc ", "a@b", "x".repeat(21).as_str()] {
            assert!(!Profile::name_is_valid(bad.as_bytes()), "{bad}");
        }
    }

    #[test]
    fn stored_sizes_hold_the_largest_values() {
        let p = Party {
            player: [1; 32],
            signer: [2; 32],
            limit_from: 1,
        };
        let mut record = MatchRecord::open(
            MatchId {
                opener: [1; 32],
                n: u64::MAX,
            },
            MatchMeta {
                private: true,
                asset: 255,
            },
            [3; 32],
            [4; 32],
            1,
            crate::ledger::GEMA,
            p,
            1,
        )
        .unwrap();
        record
            .join(
                Party {
                    player: [5; 32],
                    ..p
                },
                Terms {
                    game: [3; 32],
                    entry: crate::ledger::GEMA,
                    private: true,
                },
                Some([5; 32]),
                1,
                2,
            )
            .unwrap();
        record.settle(Outcome::Winner(1), Build::Same, 3).unwrap();
        // the largest Match: joined, won, and naming its opponent
        let state = MatchState {
            bump: 1,
            rules_version: RULES_VERSION,
            inner: record,
            listing_epoch: 1,
            payer: Pubkey::default(),
            opponent: Some(Pubkey::new_from_array([5; 32])),
        };
        let mut bytes = Vec::new();
        state.try_serialize(&mut bytes).unwrap();
        assert_eq!(bytes.len(), MatchState::SPACE);
        assert_eq!(MatchState::SPACE, 391);

        let receipt = SettlementReceipt {
            bump: 1,
            match_key: Pubkey::default(),
            payer: Pubkey::default(),
            receipt: crate::ledger::lifecycle::Receipt {
                id: record.id,
                kind: crate::ledger::lifecycle::RunKind::Win { winner: 1 },
                at: 1,
            },
        };
        let mut bytes = Vec::new();
        receipt.try_serialize(&mut bytes).unwrap();
        assert!(bytes.len() <= SettlementReceipt::SPACE, "{}", bytes.len());
    }
}
