use crate::engine;
use anchor_lang::error::ErrorCode;
use anchor_lang::prelude::*;
use table_kit::TableSeats;
pub use table_kit::{CommitGuard, Ring, Slot, RING_LEN};

pub const CONFIG_SEED: &[u8] = b"config";
pub const SPONSOR_SEED: &[u8] = b"sponsor";
pub const FUEL_SEED: &[u8] = b"fuel";
pub const TABLE_SEED: &[u8] = b"table";
pub const ASSIGN_SEED: &[u8] = b"assign";
pub const BOARD_SEED: &[u8] = b"board";
pub const VAULT_SEED: &[u8] = b"vault";
/// The address the VRF callback of one request must name (see `Table::vrf_nonce`).
pub const VRF_REQUEST_SEED: &[u8] = b"vrfreq";
/// The PDA registered in tesoro_core as this Game's settlement authority.
pub const AUTHORITY_SEED: &[u8] = b"authority";

// ---------------------------------------------------------------------------------------------
// Time. Phases on a table run in rollup slots, so a stalled clock never costs a Player a Match.
// ---------------------------------------------------------------------------------------------

/// Rollup slots per second, measured on devnet-tee (ticket 01: 99.99 slots/s, 10 ms per slot).
pub const SLOTS_PER_SEC: u64 = 100;

/// Both Players must check in within this long of the Match beginning on the table.
pub const CHECKIN_SECS: u64 = 60;
/// From the second check-in to the Seed arriving and `start`; a request is retried every
/// `SEED_RETRY_SECS` inside it, never extending it.
pub const SEED_SECS: u64 = 60;
pub const SEED_RETRY_SECS: u64 = 20;
/// Requests inside one `SEED_SECS` window (the first and its retries).
pub const MAX_SEED_REQUESTS: u8 = 3;
/// From `start` to the run: both Players see the countdown.
pub const GET_READY_SECS: u64 = 10;
/// The run.
pub const PLAY_SECS: u64 = 90;
/// From this long before the end both Players' scores are hidden, and a `play` writes only the
/// Player's own hidden seat.
pub const HIDE_LAST_SECS: u64 = 10;
/// A move counts if it reaches the table this long after the run ended (F1).
pub const GRACE_SECS: u64 = 3;
/// Closing, committing and finalizing leave room after the run.
pub const CLOSE_MARGIN_SECS: u64 = 60;
/// The longest a Match needs from `begin_match`, as the Game authority checks at assignment: every
/// phase plus the close margin (proposal: 7 minutes).
/// A close after this many slots past a window no longer judges the aggregate slot rate.
pub const CLOSE_GRACE_SLOTS: u64 = CLOSE_MARGIN_SECS * SLOTS_PER_SEC;
pub const ASSIGN_BUDGET_SECS: i64 = 7 * 60;

pub const CHECKIN_SLOTS: u64 = CHECKIN_SECS * SLOTS_PER_SEC;
pub const SEED_SLOTS: u64 = SEED_SECS * SLOTS_PER_SEC;
pub const SEED_RETRY_SLOTS: u64 = SEED_RETRY_SECS * SLOTS_PER_SEC;
pub const GET_READY_SLOTS: u64 = GET_READY_SECS * SLOTS_PER_SEC;
pub const PLAY_SLOTS: u64 = PLAY_SECS * SLOTS_PER_SEC;
pub const FREEZE_OFFSET_SLOTS: u64 = (PLAY_SECS - HIDE_LAST_SECS) * SLOTS_PER_SEC;
pub const END_OFFSET_SLOTS: u64 = (PLAY_SECS + GRACE_SECS) * SLOTS_PER_SEC;

/// Moves per `play` transaction.
pub const MAX_PLAY_BATCH: usize = 8;
/// Pacing: moves landed by slot `s` are at most `MOVES_PER_SEC` per elapsed second plus a burst.
pub const MOVES_PER_SEC: u64 = 4;
pub const MOVE_BURST: u64 = 6;
/// Outage rule: over a stretch of at least `STALL_SECS` of wall-clock time, the rollup ran fewer
/// than this many slots per thousand it should have (`SLOTS_PER_SEC` per second).
pub const OUTAGE_RATIO_PERMILLE: u64 = 500;
pub const STALL_SECS: i64 = 5;
/// Equal scores with both Players under this many moves are a no-show, not a draw (F3).
pub const TRIVIAL_MOVES: u16 = 5;
/// Version of `engine.rs` the move logs are written for.
pub const ENGINE_VERSION: u8 = 1;

/// Seconds from the assignment within which the Match must begin on its table.
pub const START_WINDOW_SECS: i64 = 300;
/// How long tesoro_core keeps refunds closed to everyone but this Game, counted from the
/// assignment: well past the start window and the whole Match, so a finished Match is settled
/// before anyone can refund it.
pub const TABLE_WINDOW_SECS: i64 = 24 * 60 * 60;
/// A finished table waits this long before it is reset, so clients can read the final board.
pub const RESET_DELAY_SECS: i64 = 30;
/// A receipt is trusted only this long after it was written.
pub const RELEASE_DELAY_SECS: i64 = 60;
/// A ring slot whose core Match account has vanished is freed after this long.
pub const STALE_SLOT_SECS: i64 = 15 * 24 * 60 * 60;
/// Hard ceiling on tables per generation, whatever `TableConfig.max_tables` says.
pub const MAX_TABLES_HARD: u16 = 256;
/// Lamports a new table gets for the rent of its ephemeral seats and permissions.
pub const TABLE_BUFFER_LAMPORTS: u64 = 30_000_000;

/// A table between Matches.
pub const TABLE_IDLE: u8 = 0;
/// A Match began; the seats are handed to its Players and they check in.
pub const TABLE_ASSIGNED: u8 = 1;
/// Both checked in; the Seed is being drawn.
pub const TABLE_SEEDING: u8 = 2;
/// `start` set the clock. The run begins at `start_slot` (the countdown before it is get-ready,
/// the 90 s after it is running; the program derives which from the slot).
pub const TABLE_GET_READY: u8 = 3;
/// The result is in the ring; the table waits to be committed, wiped and reset.
pub const TABLE_CLOSED: u8 = 4;

/// Why a Match ended the way it did (public, for the result screen).
pub const REASON_NONE: u8 = 0;
/// Both ran; the scores (or a zero-move side) decided.
pub const REASON_PLAYED: u8 = 1;
/// One Player never checked in: the other won.
pub const REASON_ABSENT: u8 = 2;
/// Neither checked in: refund.
pub const REASON_NEITHER: u8 = 3;
/// The Seed never arrived: refund.
pub const REASON_NO_SEED: u8 = 4;
/// The rollup stalled: refund.
pub const REASON_VOID: u8 = 5;
/// Both checked in and nobody moved: no-show.
pub const REASON_NO_SHOW: u8 = 6;
/// Equal scores with both under `TRIVIAL_MOVES`: no-show.
pub const REASON_TRIVIAL: u8 = 7;
/// Equal scores: a draw, refunded.
pub const REASON_DRAW: u8 = 8;

pub const NO_SEAT: u8 = 255;
const _: () = assert!(RING_LEN == 8);
const LOG_LEN: usize = engine::MAX_MOVES as usize;

/// What a Player's move looks like in an instruction.
#[derive(Clone, Copy, AnchorSerialize, AnchorDeserialize)]
pub struct MoveArg {
    pub piece: u16,
    pub x: u8,
    pub y: u8,
}

/// What a Player's instruction names. The program refuses any mismatch, which makes a
/// transaction held back from an earlier Match worthless in a later one on the same table.
#[derive(Clone, Copy, AnchorSerialize, AnchorDeserialize, PartialEq, Eq, Debug)]
pub struct Binding {
    pub tesoro_match: Pubkey,
    pub generation: u16,
    pub epoch: u64,
}

/// One packed move: the piece's place in its hand (2 bits), then `x` (3) and `y` (3).
pub fn pack_move(hand_base: u32, m: &MoveArg) -> u8 {
    let place = (u32::from(m.piece).wrapping_sub(hand_base) & 3) as u8;
    (place << 6) | ((m.x & 7) << 3) | (m.y & 7)
}

/// Whether the outage rule says the rollup stalled over `slots` of progress in `secs` of wall
/// clock: at least `STALL_SECS` of it and fewer than `OUTAGE_RATIO_PERMILLE` of the slots a
/// healthy rollup makes.
pub fn stalled(slots: u64, secs: i64) -> bool {
    if secs < STALL_SECS {
        return false;
    }
    let Ok(secs) = u64::try_from(secs) else {
        return false;
    };
    u128::from(slots).saturating_mul(1000)
        < u128::from(OUTAGE_RATIO_PERMILLE)
            .saturating_mul(u128::from(SLOTS_PER_SEC))
            .saturating_mul(u128::from(secs))
}

/// Game-wide settings. The upgrade authority names the operator (the key that creates tables and
/// assigns Matches), the current table generation (which may only rise) and the table cap.
#[account]
#[derive(InitSpace, Debug)]
pub struct TableConfig {
    pub bump: u8,
    pub operator: Pubkey,
    pub generation: u16,
    pub max_tables: u16,
}

/// A program-owned lamport holder, delegated once, that pays the commits as the fee payer.
#[account]
#[derive(InitSpace, Debug)]
pub struct Sponsor {
    pub bump: u8,
}

/// A delegated lamport reserve the operator empties into the Sponsor inside the rollup.
#[account]
#[derive(InitSpace, Debug)]
pub struct Fuel {
    pub bump: u8,
    pub n: u8,
}

/// The write-once binding of one tesoro_core Match to one table and one epoch. Created on base by
/// the operator, read by the table in the rollup and by `finalize` on base.
#[account]
#[derive(InitSpace, Debug)]
pub struct Assignment {
    pub bump: u8,
    pub tesoro_match: Pubkey,
    pub generation: u16,
    pub index: u16,
    pub epoch: u64,
    /// Seat 0 opened the tesoro_core Match, seat 1 joined (the Players' authorities).
    pub players: [Pubkey; 2],
    /// The seat key each Player named in their entry (the wallet again when they named none).
    pub signers: [Pubkey; 2],
    /// Unix time by which the Match must have begun on the table.
    pub start_deadline: i64,
    /// Who paid this account's rent; it goes back there when the Assignment is closed.
    pub payer: Pubkey,
}

/// The moves of a finished Match, kept in the ring entry of its result until tesoro_core has
/// frozen the Match. Public once the Match is over. `moves` and `offsets` hold both seats,
/// seat 0 first: a seat's moves are `pack_move` bytes, its offsets are slot counts from
/// `start_slot` (two bytes little-endian each) for the transaction that carried the move.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace, Debug, PartialEq, Eq)]
pub struct RunLog {
    pub engine_version: u8,
    /// The Seed both Players played, public once the Match is over.
    pub seed: u64,
    /// SHA-256 over the Seed, the Match, the epoch and the engine version.
    pub seed_hash: [u8; 32],
    pub start_slot: u64,
    /// Why the Match ended (`REASON_*`).
    pub reason: u8,
    pub scores: [u32; 2],
    pub counts: [u16; 2],
    pub moves: [u8; 2 * LOG_LEN],
    pub offsets: [u8; 4 * LOG_LEN],
}

impl RunLog {
    pub fn blank() -> Self {
        Self {
            engine_version: 0,
            seed: 0,
            seed_hash: [0; 32],
            start_slot: 0,
            reason: 0,
            scores: [0; 2],
            counts: [0; 2],
            moves: [0; 2 * LOG_LEN],
            offsets: [0; 4 * LOG_LEN],
        }
    }
}

/// A persistent table. Delegated once and never undelegated in normal running; only this public
/// account is ever committed to Solana. Its two `Board` seats and the `Vault` are rollup-only
/// accounts that live as long as the table does.
#[account]
#[derive(InitSpace, Debug)]
pub struct Table {
    pub bump: u8,
    pub generation: u16,
    pub index: u16,
    /// Rises at every reset; a Match is bound to one epoch.
    pub epoch: u64,
    pub phase: u8,
    /// The two Boards and the Vault exist (created once, kept for the table's life).
    pub seats_created: bool,
    /// The Boards belong to the current Match's Players.
    pub seats_open: bool,
    /// The result is in and not yet committed.
    pub dirty: bool,
    /// The Match on the table (default key while Idle).
    pub tesoro_match: Pubkey,
    /// Its ring slot.
    pub slot: u8,
    pub start_deadline: i64,
    /// Seat 0 opened the tesoro_core Match, seat 1 joined.
    pub players: [Pubkey; 2],
    /// Each seat's key, copied from the Match with `players`: it may act for the seat beside the
    /// wallet.
    pub signers: [Pubkey; 2],
    pub checked_in: [bool; 2],
    /// Slot and clock when the Match began on the table.
    pub assigned_slot: u64,
    pub assigned_ts: i64,
    /// Slot when the second check-in started the Seed window.
    pub seeding_slot: u64,
    /// Counts VRF requests on this table, never reset. The callback of request `n` must name the
    /// address `["vrfreq", table, n]`, so an answer to any other request is refused.
    pub vrf_nonce: u64,
    pub req_nonce: u64,
    pub req_pending: bool,
    pub req_epoch: u64,
    pub req_slot: u64,
    pub req_count: u8,
    /// The Seed was stored in the Vault. Says nothing about its value.
    pub seed_ready: bool,
    /// Slot and clock when `start` set the clock.
    pub ready_slot: u64,
    pub ready_ts: i64,
    /// First slot of the run (`ready_slot` + the get-ready countdown); zero before `start`.
    pub start_slot: u64,
    /// Each seat's last seen score and move count: written by `play` until the freeze, then by
    /// nothing until `close`.
    pub shown_score: [u32; 2],
    pub shown_moves: [u16; 2],
    pub over_at: i64,
    pub reason: u8,
    /// Ring outcome code of the result (`OUTCOME_*`), `OUTCOME_NONE` before `close`.
    pub outcome: u8,
    pub final_scores: [u32; 2],
    pub final_moves: [u16; 2],
    /// Results of finished Matches, kept until tesoro_core has frozen them.
    pub ring: Ring,
    /// The run log of each ring slot, same index.
    #[max_len(8)]
    pub logs: Vec<RunLog>,
    /// When the table may be committed again if a commit was lost on its way to base.
    pub commit: CommitGuard,
}

impl Table {
    pub fn new(bump: u8, generation: u16, index: u16) -> Self {
        Self {
            bump,
            generation,
            index,
            epoch: 0,
            phase: TABLE_IDLE,
            seats_created: false,
            seats_open: false,
            dirty: false,
            tesoro_match: Pubkey::default(),
            slot: 0,
            start_deadline: 0,
            players: [Pubkey::default(); 2],
            signers: [Pubkey::default(); 2],
            checked_in: [false; 2],
            assigned_slot: 0,
            assigned_ts: 0,
            seeding_slot: 0,
            vrf_nonce: 0,
            req_nonce: 0,
            req_pending: false,
            req_epoch: 0,
            req_slot: 0,
            req_count: 0,
            seed_ready: false,
            ready_slot: 0,
            ready_ts: 0,
            start_slot: 0,
            shown_score: [0; 2],
            shown_moves: [0; 2],
            over_at: 0,
            reason: REASON_NONE,
            outcome: 0,
            final_scores: [0; 2],
            final_moves: [0; 2],
            ring: Ring::default(),
            logs: vec![RunLog::blank(); RING_LEN],
            commit: CommitGuard::default(),
        }
    }

    /// Forgets the finished Match and moves to the next epoch. The ring and its logs, the seats'
    /// existence and the request counter stay.
    pub fn reset(&mut self) -> Option<()> {
        let epoch = self.epoch.checked_add(1)?;
        let (ring, nonce, created, commit) =
            (self.ring, self.vrf_nonce, self.seats_created, self.commit);
        let logs = std::mem::take(&mut self.logs);
        *self = Self::new(self.bump, self.generation, self.index);
        self.epoch = epoch;
        self.ring = ring;
        self.logs = logs;
        self.vrf_nonce = nonce;
        self.seats_created = created;
        self.commit = commit;
        Some(())
    }

    /// The address a VRF callback must name for the request numbered `nonce`.
    pub fn request_marker(table: &Pubkey, nonce: u64) -> Pubkey {
        Pubkey::find_program_address(
            &[VRF_REQUEST_SEED, table.as_ref(), &nonce.to_le_bytes()],
            &crate::ID,
        )
        .0
    }

    pub fn binding(&self) -> Binding {
        Seating::binding(self)
    }

    /// Last slot at which a check-in is accepted.
    pub fn checkin_end(&self) -> Option<u64> {
        self.assigned_slot.checked_add(CHECKIN_SLOTS)
    }

    /// Last slot at which `start` is accepted.
    pub fn seed_end(&self) -> Option<u64> {
        self.seeding_slot.checked_add(SEED_SLOTS)
    }

    /// From this slot `play` writes no public byte.
    pub fn freeze_slot(&self) -> Option<u64> {
        self.start_slot.checked_add(FREEZE_OFFSET_SLOTS)
    }

    /// Last slot at which a move counts.
    pub fn play_end(&self) -> Option<u64> {
        self.start_slot.checked_add(END_OFFSET_SLOTS)
    }
}

/// Bytes of a table's head after the discriminator: every field before `ring`.
pub const TABLE_HEAD_LEN: usize = 305;
/// Where `shown_score` and `shown_moves` start in a table account.
pub const SHOWN_SCORE_AT: usize = 279;
pub const SHOWN_MOVES_AT: usize = 287;

/// The head of a `Table`: its fields before `ring`, in the same order and encoding. `play` and
/// `play_hidden` decode a table through this, so they never pay for the ring and the run logs
/// they do not read. Anchor loads it and checks it as it does a `Table` (owner, discriminator,
/// seeds) and writes nothing back: `show` is the one write, and a change made to a decoded head
/// is lost.
#[derive(AnchorDeserialize, Clone, Debug)]
pub struct TableHead {
    pub bump: u8,
    pub generation: u16,
    pub index: u16,
    pub epoch: u64,
    pub phase: u8,
    pub seats_created: bool,
    pub seats_open: bool,
    pub dirty: bool,
    pub tesoro_match: Pubkey,
    pub slot: u8,
    pub start_deadline: i64,
    pub players: [Pubkey; 2],
    pub signers: [Pubkey; 2],
    pub checked_in: [bool; 2],
    pub assigned_slot: u64,
    pub assigned_ts: i64,
    pub seeding_slot: u64,
    pub vrf_nonce: u64,
    pub req_nonce: u64,
    pub req_pending: bool,
    pub req_epoch: u64,
    pub req_slot: u64,
    pub req_count: u8,
    pub seed_ready: bool,
    pub ready_slot: u64,
    pub ready_ts: i64,
    pub start_slot: u64,
    pub shown_score: [u32; 2],
    pub shown_moves: [u16; 2],
    pub over_at: i64,
    pub reason: u8,
    pub outcome: u8,
    pub final_scores: [u32; 2],
    pub final_moves: [u16; 2],
}

impl TableHead {
    /// From this slot `play` writes no public byte.
    pub fn freeze_slot(&self) -> Option<u64> {
        self.start_slot.checked_add(FREEZE_OFFSET_SLOTS)
    }

    /// Last slot at which a move counts.
    pub fn play_end(&self) -> Option<u64> {
        self.start_slot.checked_add(END_OFFSET_SLOTS)
    }

    /// Shows a seat's score and move count on the public table: the only table bytes `play`
    /// writes.
    pub fn show(table: &AccountInfo, seat: usize, score: u32, moves: u16) -> Option<()> {
        (seat < 2).then_some(())?;
        let mut data = table.try_borrow_mut_data().ok()?;
        let score_at = SHOWN_SCORE_AT.checked_add(seat.checked_mul(4)?)?;
        let moves_at = SHOWN_MOVES_AT.checked_add(seat.checked_mul(2)?)?;
        data.get_mut(score_at..score_at.checked_add(4)?)?
            .copy_from_slice(&score.to_le_bytes());
        data.get_mut(moves_at..moves_at.checked_add(2)?)?
            .copy_from_slice(&moves.to_le_bytes());
        Some(())
    }
}

impl anchor_lang::Owner for TableHead {
    fn owner() -> Pubkey {
        crate::ID
    }
}

impl anchor_lang::Discriminator for TableHead {
    const DISCRIMINATOR: &'static [u8] = Table::DISCRIMINATOR;
}

impl AccountSerialize for TableHead {}

impl AccountDeserialize for TableHead {
    fn try_deserialize(buf: &mut &[u8]) -> Result<Self> {
        let given = buf
            .get(..Table::DISCRIMINATOR.len())
            .ok_or(ErrorCode::AccountDiscriminatorNotFound)?;
        if given != Table::DISCRIMINATOR {
            return Err(error!(ErrorCode::AccountDiscriminatorMismatch).with_account_name("Table"));
        }
        Self::try_deserialize_unchecked(buf)
    }

    fn try_deserialize_unchecked(buf: &mut &[u8]) -> Result<Self> {
        let mut data = buf
            .get(Table::DISCRIMINATOR.len()..)
            .ok_or(ErrorCode::AccountDidNotDeserialize)?;
        AnchorDeserialize::deserialize(&mut data)
            .map_err(|_| ErrorCode::AccountDidNotDeserialize.into())
    }
}

/// In the IDL an instruction that takes a table through its head names the `Table` account,
/// which is what a client reads there.
#[cfg(feature = "idl-build")]
impl anchor_lang::IdlBuild for TableHead {
    fn create_type() -> Option<anchor_lang::idl::types::IdlTypeDef> {
        <Table as anchor_lang::IdlBuild>::create_type()
    }

    fn insert_types(
        types: &mut std::collections::BTreeMap<String, anchor_lang::idl::types::IdlTypeDef>,
    ) {
        <Table as anchor_lang::IdlBuild>::insert_types(types)
    }

    fn get_full_path() -> String {
        <Table as anchor_lang::IdlBuild>::get_full_path()
    }
}

/// What the binding and seat checks read from a table: the whole `Table`, or its head.
pub trait Seating {
    fn binding(&self) -> Binding;
    fn seats(&self) -> TableSeats<'_>;
    fn signers(&self) -> &[Pubkey; 2];
}

macro_rules! seating {
    ($table:ty) => {
        impl Seating for $table {
            fn binding(&self) -> Binding {
                Binding {
                    tesoro_match: self.tesoro_match,
                    generation: self.generation,
                    epoch: self.epoch,
                }
            }

            fn seats(&self) -> TableSeats<'_> {
                TableSeats {
                    players: &self.players,
                    tesoro_match: self.tesoro_match,
                    epoch: self.epoch,
                    seats_open: self.seats_open,
                }
            }

            fn signers(&self) -> &[Pubkey; 2] {
                &self.signers
            }
        }
    };
}
seating!(Table);
seating!(TableHead);

/// The Seed of a Match, drawn from the VRF output at the callback. It is computed inside the
/// rollup, kept in the Vault and copied to a Board at `begin`; the output itself is never stored.
pub fn derive_seed(
    tesoro_match: &Pubkey,
    generation: u16,
    index: u16,
    epoch: u64,
    request_nonce: u64,
    randomness: &[u8; 32],
) -> u64 {
    let digest = anchor_lang::solana_program::hash::hashv(&[
        b"tesoro/block-burst/seed",
        tesoro_match.as_ref(),
        &generation.to_le_bytes(),
        &index.to_le_bytes(),
        &epoch.to_le_bytes(),
        &request_nonce.to_le_bytes(),
        randomness,
    ])
    .to_bytes();
    let mut word = [0u8; 8];
    word.copy_from_slice(&digest[..8]);
    u64::from_le_bytes(word)
}

/// The VRF input the program chooses for a request: never anything a client sent.
pub fn request_input(
    tesoro_match: &Pubkey,
    generation: u16,
    index: u16,
    epoch: u64,
    request_nonce: u64,
) -> [u8; 32] {
    anchor_lang::solana_program::hash::hashv(&[
        b"tesoro/block-burst/vrf-request",
        tesoro_match.as_ref(),
        &generation.to_le_bytes(),
        &index.to_le_bytes(),
        &epoch.to_le_bytes(),
        &request_nonce.to_le_bytes(),
    ])
    .to_bytes()
}

/// What the ring log records about the Seed.
pub fn seed_hash(seed: u64, tesoro_match: &Pubkey, epoch: u64) -> [u8; 32] {
    anchor_lang::solana_program::hash::hashv(&[
        b"tesoro/block-burst/seed-hash",
        &seed.to_le_bytes(),
        tesoro_match.as_ref(),
        &epoch.to_le_bytes(),
        &[ENGINE_VERSION],
    ])
    .to_bytes()
}

/// The zero-member hidden account that holds the Seed from the callback until the table is
/// reset. Nobody can read it; `begin` copies the Seed to a Board once the run has started.
#[account]
#[derive(InitSpace, PartialEq, Eq, Debug)]
pub struct Vault {
    pub bump: u8,
    pub table: Pubkey,
    pub ready: bool,
    pub seed: u64,
}

impl Vault {
    pub fn blank(bump: u8, table: Pubkey) -> Self {
        Self {
            bump,
            table,
            ready: false,
            seed: 0,
        }
    }

    pub fn wipe(&mut self) {
        *self = Self::blank(self.bump, self.table);
    }

    pub fn is_blank(&self) -> bool {
        *self == Self::blank(self.bump, self.table)
    }
}

/// One Player's hidden seat: an ephemeral account (rollup-only, never committed) behind a private
/// permission, created once with the table and kept for its life. Between Matches the data is
/// zeroed and the permission's member swapped to nobody and then to the next Player.
///
/// It holds the Player's board, the Seed (from `begin`), the true score and move count, and the
/// move log with the landing slot of every move.
#[account]
#[derive(InitSpace, PartialEq, Eq, Debug)]
pub struct Board {
    pub bump: u8,
    pub table: Pubkey,
    pub seat: u8,
    /// The Player who may read this seat now; default while the seat is wiped.
    pub player: Pubkey,
    /// The seat key that may act and read beside `player`; default while the seat is wiped.
    pub signer: Pubkey,
    /// The Match and epoch the seat was handed over for.
    pub tesoro_match: Pubkey,
    pub epoch: u64,
    /// 0 until the run began, then what the Player's app chose in `begin` and names in every play.
    /// Anybody can simulate a play that names this Player as the signer; without the pass every one
    /// is refused alike, so the answers say nothing about how this run stands.
    pub pass: u64,
    pub seed: u64,
    pub occ: u64,
    pub gems: u64,
    pub score: u32,
    pub moves: u16,
    pub used: u8,
    pub over: bool,
    /// Slot and clock of `begin` or of the latest `play`, for the outage rule.
    pub last_slot: u64,
    pub last_ts: i64,
    /// The rollup stalled between two of this Player's transactions.
    pub stalled: bool,
    /// Packed moves (`pack_move`).
    pub log: [u8; LOG_LEN],
    /// Per move: slots from `start_slot` to the transaction that carried it, little-endian u16.
    pub offsets: [u8; 2 * LOG_LEN],
}

impl Board {
    /// A seat with no Player and no data.
    pub fn blank(bump: u8, table: Pubkey, seat: u8) -> Self {
        Self {
            bump,
            table,
            seat,
            player: Pubkey::default(),
            signer: Pubkey::default(),
            tesoro_match: Pubkey::default(),
            epoch: 0,
            pass: 0,
            seed: 0,
            occ: 0,
            gems: 0,
            score: 0,
            moves: 0,
            used: 0,
            over: false,
            last_slot: 0,
            last_ts: 0,
            stalled: false,
            log: [0; LOG_LEN],
            offsets: [0; 2 * LOG_LEN],
        }
    }

    /// Nothing the previous Match left is readable: the seat is back to a blank state.
    pub fn wipe(&mut self) {
        *self = Self::blank(self.bump, self.table, self.seat);
    }

    pub fn is_blank(&self) -> bool {
        *self == Self::blank(self.bump, self.table, self.seat)
    }

    pub fn began(&self) -> bool {
        self.pass != 0
    }

    pub fn engine_state(&self) -> engine::State {
        engine::State {
            seed: self.seed,
            occ: self.occ,
            gems: self.gems,
            score: self.score,
            moves: self.moves,
            used: self.used,
            over: self.over,
        }
    }

    pub fn store_engine_state(&mut self, s: &engine::State) {
        self.occ = s.occ;
        self.gems = s.gems;
        self.score = s.score;
        self.moves = s.moves;
        self.used = s.used;
        self.over = s.over;
    }

    pub fn set_offset(&mut self, index: usize, offset: u16) -> Option<()> {
        let at = index.checked_mul(2)?;
        self.offsets
            .get_mut(at..at.checked_add(2)?)?
            .copy_from_slice(&offset.to_le_bytes());
        Some(())
    }
}

/// Lengths of the pre-table per-Match `Board` records still on devnet. `retire_legacy_account`
/// closes exactly these; the guard treats them as retire-only. A current `Board` is never one of them.
pub const LEGACY_BOARD_LENGTHS: [usize; 2] = [605, 853];
const _: () = {
    let mut i = 0;
    while i < LEGACY_BOARD_LENGTHS.len() {
        #[allow(clippy::indexing_slicing)]
        let len = LEGACY_BOARD_LENGTHS[i];
        assert!(len != 8 + Board::INIT_SPACE);
        i += 1;
    }
};

#[cfg(test)]
mod tests {
    use super::*;

    /// A table with a different value in every head field.
    fn marked_table() -> Table {
        let key = |n: u8| Pubkey::new_from_array([n; 32]);
        let mut t = Table::new(201, 0x0203, 0x0405);
        t.epoch = 6;
        t.phase = 7;
        t.seats_created = true;
        t.seats_open = true;
        t.dirty = true;
        t.tesoro_match = key(8);
        t.slot = 9;
        t.start_deadline = 10;
        t.players = [key(11), key(12)];
        t.signers = [key(13), key(14)];
        t.checked_in = [true, false];
        t.assigned_slot = 15;
        t.assigned_ts = 16;
        t.seeding_slot = 17;
        t.vrf_nonce = 18;
        t.req_nonce = 19;
        t.req_pending = true;
        t.req_epoch = 20;
        t.req_slot = 21;
        t.req_count = 22;
        t.seed_ready = true;
        t.ready_slot = 23;
        t.ready_ts = 24;
        t.start_slot = 25;
        t.shown_score = [0x2626_2626, 0x2727_2727];
        t.shown_moves = [0x2828, 0x2929];
        t.over_at = 30;
        t.reason = 31;
        t.outcome = 32;
        t.final_scores = [33, 34];
        t.final_moves = [35, 36];
        t
    }

    fn account_bytes(t: &Table) -> Vec<u8> {
        let mut bytes = Vec::new();
        t.try_serialize(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn the_head_is_the_tables_fields_before_the_ring_and_stops_there() {
        let table = marked_table();
        let bytes = account_bytes(&table);
        let mut rest = &bytes[8..];
        let head = <TableHead as AnchorDeserialize>::deserialize(&mut rest).unwrap();
        assert_eq!(bytes.len() - 8 - rest.len(), TABLE_HEAD_LEN);
        let ring = Table::INIT_SPACE - TABLE_HEAD_LEN - (4 + RING_LEN * RunLog::INIT_SPACE) - 9;
        assert_eq!(
            ring,
            Ring::INIT_SPACE,
            "nothing sits between the head and the ring"
        );
        // Naming every field of both: a field added to one and not the other does not compile.
        let Table {
            bump,
            generation,
            index,
            epoch,
            phase,
            seats_created,
            seats_open,
            dirty,
            tesoro_match,
            slot,
            start_deadline,
            players,
            signers,
            checked_in,
            assigned_slot,
            assigned_ts,
            seeding_slot,
            vrf_nonce,
            req_nonce,
            req_pending,
            req_epoch,
            req_slot,
            req_count,
            seed_ready,
            ready_slot,
            ready_ts,
            start_slot,
            shown_score,
            shown_moves,
            over_at,
            reason,
            outcome,
            final_scores,
            final_moves,
            ring: _,
            logs: _,
            commit: _,
        } = table;
        let h = head;
        assert_eq!(
            (h.bump, h.generation, h.index, h.epoch, h.phase),
            (bump, generation, index, epoch, phase)
        );
        assert_eq!(
            (h.seats_created, h.seats_open, h.dirty, h.tesoro_match),
            (seats_created, seats_open, dirty, tesoro_match)
        );
        assert_eq!(
            (h.slot, h.start_deadline, h.players, h.signers, h.checked_in),
            (slot, start_deadline, players, signers, checked_in)
        );
        assert_eq!(
            (h.assigned_slot, h.assigned_ts, h.seeding_slot, h.vrf_nonce),
            (assigned_slot, assigned_ts, seeding_slot, vrf_nonce)
        );
        assert_eq!(
            (h.req_nonce, h.req_pending, h.req_epoch, h.req_slot),
            (req_nonce, req_pending, req_epoch, req_slot)
        );
        assert_eq!(
            (h.req_count, h.seed_ready, h.ready_slot, h.ready_ts),
            (req_count, seed_ready, ready_slot, ready_ts)
        );
        assert_eq!(
            (h.start_slot, h.shown_score, h.shown_moves, h.over_at),
            (start_slot, shown_score, shown_moves, over_at)
        );
        assert_eq!(
            (h.reason, h.outcome, h.final_scores, h.final_moves),
            (reason, outcome, final_scores, final_moves)
        );
    }

    #[test]
    fn the_shown_score_and_move_count_sit_where_show_writes_them() {
        let bytes = account_bytes(&marked_table());
        assert_eq!(
            bytes[SHOWN_SCORE_AT..SHOWN_SCORE_AT + 8],
            [0x26, 0x26, 0x26, 0x26, 0x27, 0x27, 0x27, 0x27]
        );
        assert_eq!(
            bytes[SHOWN_MOVES_AT..SHOWN_MOVES_AT + 4],
            [0x28, 0x28, 0x29, 0x29]
        );
    }

    #[test]
    fn a_head_is_decoded_only_from_a_table_account() {
        let bytes = account_bytes(&marked_table());
        assert!(TableHead::try_deserialize(&mut bytes.as_slice()).is_ok());
        let mut other = bytes.clone();
        other[0] ^= 0xff;
        let code = |r: Result<TableHead>| match r.unwrap_err() {
            Error::AnchorError(e) => e.error_code_number,
            Error::ProgramError(e) => panic!("{e:?}"),
        };
        assert_eq!(
            code(TableHead::try_deserialize(&mut other.as_slice())),
            ErrorCode::AccountDiscriminatorMismatch as u32
        );
        assert_eq!(
            code(TableHead::try_deserialize(&mut &bytes[..7])),
            ErrorCode::AccountDiscriminatorNotFound as u32
        );
        assert_eq!(
            code(TableHead::try_deserialize(
                &mut &bytes[..8 + TABLE_HEAD_LEN - 1]
            )),
            ErrorCode::AccountDidNotDeserialize as u32
        );
        assert!(TableHead::try_deserialize(&mut &bytes[..8 + TABLE_HEAD_LEN]).is_ok());
    }
}
