//! Draw helpers: sealing, the forged VRF callback, prize points computed the way the app and
//! keeper compute them, claims and pushes, rollover and closes.

use super::*;
use anchor_lang::solana_program::hash::hash;
use anchor_spl::associated_token::get_associated_token_address;
use ephemeral_rollups_sdk::vrf::consts as vrf;
use tesoro_core::ledger::TXP_SHARDS;
use tournament_rules::draw::{drawn_point, drawn_point_preimage};
use tournament_rules::plan::Prize;

pub fn vrf_program() -> APk {
    APk::new_from_array(vrf::VRF_PROGRAM_ID.to_bytes())
}
pub fn vrf_queue() -> APk {
    APk::new_from_array(vrf::DEFAULT_QUEUE.to_bytes())
}
/// The identity the VRF program signs this program's callbacks with.
pub fn vrf_identity() -> APk {
    APk::new_from_array(vrf::scoped_vrf_identity(&tesoro_core::ID).to_bytes())
}
pub fn kyc_claim_pda(n: u64, nullifier: &[u8; 32]) -> APk {
    pda(&[V2, KYC_SEED, &n.to_le_bytes(), nullifier])
}
/// A wallet's canonical USDO account.
pub fn usdo_ata(wallet: APk) -> APk {
    get_associated_token_address(&wallet, &usdo_mint())
}
pub const ATA_PROGRAM: APk = anchor_spl::associated_token::ID;

/// What the tests let a provider take from the payer per ask (more than either charges).
pub const MAX_ASK_LAMPORTS: u64 = 5_000_000;

pub fn orao_program() -> APk {
    tesoro_core::orao::PROGRAM_ID
}
pub fn orao_network_state() -> APk {
    tesoro_core::orao::NETWORK_STATE
}
/// The SOL treasury the test network state names.
pub fn orao_treasury() -> APk {
    APk::new_from_array([0x7e; 32])
}

/// ORAO in LiteSVM: a program that accepts any call (its request is checked against ORAO's own
/// types in `orao.rs` and against its real build in a local run), and its network state.
pub fn install_orao(svm: &mut LiteSVM) {
    litesvm_magic_stub::install_at(svm, s(orao_program()));
    let state = orao_solana_vrf::state::NetworkState {
        config: orao_solana_vrf::state::NetworkConfiguration {
            authority: APk::new_unique(),
            treasury: orao_treasury(),
            request_fee: 500_000,
            fulfillment_authorities: vec![APk::new_unique(); 3],
            token_fee_config: None,
        },
        num_received: 0,
    };
    let mut data = vec![];
    anchor_lang::AccountSerialize::try_serialize(&state, &mut data).expect("network state");
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(
        s(orao_network_state()),
        Account {
            lamports,
            data,
            owner: s(orao_program()),
            executable: false,
            rent_epoch: 0,
        },
    )
    .expect("network state");
}

fn orao_account(request: orao_solana_vrf::state::RequestAccount) -> Vec<u8> {
    let mut data = vec![];
    anchor_lang::AccountSerialize::try_serialize(
        &orao_solana_vrf::state::RandomnessV2 { request },
        &mut data,
    )
    .expect("ORAO request");
    data
}

/// A fulfilled ORAO request for `seed`, laid out as ORAO's crate lays it out.
pub fn orao_fulfilled(seed: [u8; 32], answer: [u8; 64]) -> Vec<u8> {
    orao_account(orao_solana_vrf::state::RequestAccount::Fulfilled(
        orao_solana_vrf::state::FulfilledRequest {
            client: APk::new_unique(),
            seed,
            randomness: answer,
        },
    ))
}

pub fn orao_pending_data(seed: [u8; 32]) -> Vec<u8> {
    orao_account(orao_solana_vrf::state::RequestAccount::Pending(
        orao_solana_vrf::state::PendingRequest {
            client: APk::new_unique(),
            seed,
            responses: vec![],
        },
    ))
}

/// The settings the draw tests run with: $1 small prizes, so a few Matches fund several, and two
/// big prizes after the grand one.
pub fn draw_settings() -> Settings {
    Settings {
        prize_rules: PrizeRulesData {
            grand_bps: 2_500,
            big_count: 2,
            big_bps: 1_250,
            small_bps: 5_000,
            small_prize: USDO,
            max_small: 4_096,
        },
        ..settings()
    }
}

/// The drawn point of prize number `number` in a Tournament with `total_txp` and `randomness`.
pub fn point_of(n: u64, randomness: &[u8; 32], number: u32, total_txp: u64) -> u64 {
    let pre = drawn_point_preimage(&tesoro_core::ID.to_bytes(), n, randomness, number, 0);
    drawn_point(&hash(&pre).to_bytes(), total_txp).expect("TXP")
}

impl Env {
    /// The Config with `settings`, after setup.
    pub fn with_settings(settings: Settings) -> Self {
        Self::with_settings_and_backup(settings, BackupVrf::None)
    }

    /// The Config with `settings` and the draw's `backup`, after setup.
    pub fn with_settings_and_backup(settings: Settings, backup: BackupVrf) -> Self {
        let mut env = Self::bare();
        env.init_config(settings).expect("initialize_config");
        env.set_backup_vrf(backup).expect("set_backup_vrf");
        env.register_game();
        env.list_game(LISTED_FOR_EVER);
        env.open_tournament(1).expect("open Tournament 1");
        env
    }

    /// Ana beats Ben in a public Match of `entry`: Ana gets 100 TXP per Gema.
    pub fn public_win(&mut self, winner: &Person, loser: &Person, entry: u64) {
        let m = self.paired(winner, loser, entry, false);
        self.settle(m, MatchResult::Opener).expect("settle");
    }

    pub fn at_seal_start(&mut self, n: u64) {
        let t = self.tournament(n);
        self.set_time(t.end + t.rules.seal_grace_secs);
    }

    pub fn seal_ix(&self, n: u64, accounts: &[APk]) -> Instruction {
        let mut rem: Vec<AccountMeta> = accounts.iter().map(|k| w(record_pda(n, *k))).collect();
        let mut shards: Vec<APk> = accounts.iter().map(|k| shard_of(n, *k)).collect();
        shards.sort();
        shards.dedup();
        rem.extend(shards.into_iter().map(w));
        ix(
            accounts::Seal {
                tournament: tournament_pda(n),
            },
            instruction::Seal { n },
            rem,
        )
    }

    /// Seals the records of `accounts` (TesoroAccount keys) in Tournament `n`.
    pub fn seal(&mut self, n: u64, accounts: &[APk]) -> Result<(), FailedTransactionMetadata> {
        let i = self.seal_ix(n, accounts);
        self.send_admin(&[i])
    }

    pub fn finish_seal(&mut self, n: u64) -> Result<(), FailedTransactionMetadata> {
        let rem = (0..TXP_SHARDS).map(|k| r(shard_pda(n, k).0)).collect();
        let i = ix(
            accounts::FinishSeal {
                tournament: tournament_pda(n),
            },
            instruction::FinishSeal { n },
            rem,
        );
        self.send_admin(&[i])
    }

    /// From the seal grace: seals every record of `accounts` and finishes sealing.
    pub fn seal_all(&mut self, n: u64, accounts: &[APk]) {
        self.at_seal_start(n);
        self.seal(n, accounts).expect("seal");
        self.finish_seal(n).expect("finish_seal");
    }

    pub fn exclude(
        &mut self,
        n: u64,
        account: APk,
        by: &Keypair,
    ) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::Exclude {
                admin: a(by.pubkey()),
                config: config_pda(),
                tournament: tournament_pda(n),
                record: record_pda(n, account),
            },
            instruction::Exclude { n },
            vec![],
        );
        self.send(&[i], by, &[])
    }

    pub fn request_draw_ix(&self, n: u64) -> Instruction {
        ix(
            accounts::RequestDraw {
                config: config_pda(),
                tournament: tournament_pda(n),
                previous: (n > 1).then(|| tournament_pda(n - 1)),
                pool: pool_pda(n),
                rollover: rollover(),
                authority: authority_pda(),
                token_program: TOKEN_PROGRAM_ID,
            },
            instruction::RequestDraw { n },
            vec![],
        )
    }

    /// Freezes the prize money and starts the draw's clock.
    pub fn request_draw(&mut self, n: u64) -> Result<(), FailedTransactionMetadata> {
        let i = self.request_draw_ix(n);
        self.send_admin(&[i])
    }

    pub fn ask_magicblock_ix(
        &self,
        n: u64,
        latest_orao: Option<APk>,
        max_lamports: u64,
    ) -> Instruction {
        ix(
            accounts::AskMagicblock {
                payer: a(self.admin.pubkey()),
                tournament: tournament_pda(n),
                oracle_queue: vrf_queue(),
                latest_orao,
                program_identity: pda(&[vrf::IDENTITY]),
                vrf_program: vrf_program(),
                slot_hashes: a(solana_sdk::sysvar::slot_hashes::ID),
                system_program: anchor_lang::system_program::ID,
            },
            instruction::AskMagicblock { n, max_lamports },
            vec![],
        )
    }

    /// Asks MagicBlock in the current window (passing the latest ORAO candidate if there is one).
    pub fn ask_magicblock(&mut self, n: u64) -> Result<(), FailedTransactionMetadata> {
        let t = self.tournament(n);
        let latest = (t.req_asked == AskedFrom::Orao).then_some(t.orao_request);
        let i = self.ask_magicblock_ix(n, latest, MAX_ASK_LAMPORTS);
        self.send_admin(&[i])
    }

    /// The VRF program's callback for request `nonce`, signed by `identity` (the real one: the
    /// scoped identity PDA, which only the VRF program can sign for on chain).
    pub fn callback_as(
        &mut self,
        n: u64,
        nonce: u64,
        randomness: [u8; 32],
        identity: APk,
    ) -> Result<(), FailedTransactionMetadata> {
        let t = tournament_pda(n);
        let i = ix(
            accounts::DrawCallback {
                vrf_program_identity: identity,
                tournament: t,
                request: Tournament::request_marker(&t, nonce),
            },
            instruction::DrawCallback { randomness },
            vec![],
        );
        let payer = self.admin.insecure_clone();
        self.svm.expire_blockhash();
        let msg = solana_sdk::message::Message::new_with_blockhash(
            &[i],
            Some(&payer.pubkey()),
            &self.svm.latest_blockhash(),
        );
        let mut tx = Transaction::new_unsigned(msg);
        tx.signatures = vec![
            solana_sdk::signature::Signature::default();
            usize::from(tx.message.header.num_required_signatures)
        ];
        // Signature checks off for this one transaction: the identity PDA signs only through the
        // VRF program on chain.
        self.svm = std::mem::take(&mut self.svm).with_sigverify(false);
        let sent = self.svm.send_transaction(tx);
        self.svm = std::mem::take(&mut self.svm).with_sigverify(true);
        let meta = sent?;
        self.last_cu = meta.compute_units_consumed;
        Ok(())
    }

    /// MagicBlock answers the latest request with `randomness`.
    pub fn callback(
        &mut self,
        n: u64,
        randomness: [u8; 32],
    ) -> Result<(), FailedTransactionMetadata> {
        let nonce = self.tournament(n).req_window;
        self.callback_as(n, nonce, randomness, vrf_identity())
    }

    /// Requests the draw, asks MagicBlock and answers with `randomness`.
    pub fn draw(&mut self, n: u64, randomness: [u8; 32]) {
        self.request_draw(n).expect("request_draw");
        self.ask_magicblock(n).expect("ask_magicblock");
        self.callback(n, randomness).expect("callback");
    }

    /// The admin sets the backup for Tournaments opened from now on.
    pub fn set_backup_vrf(&mut self, backup: BackupVrf) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::SetAdmin {
                admin: a(self.admin.pubkey()),
                config: config_pda(),
            },
            instruction::SetBackupVrf { backup },
            vec![],
        );
        self.send_admin(&[i])
    }

    pub fn commit_orao_ix(&self, n: u64, latest_orao: Option<APk>) -> Instruction {
        ix(
            accounts::CommitOrao {
                tournament: tournament_pda(n),
                slot_hashes: a(solana_sdk::sysvar::slot_hashes::ID),
                latest_orao,
            },
            instruction::CommitOrao { n },
            vec![],
        )
    }

    /// Commits the ORAO window's seed (passing the latest ORAO candidate if there is one).
    pub fn commit_orao(&mut self, n: u64) -> Result<(), FailedTransactionMetadata> {
        let t = self.tournament(n);
        let latest = (t.req_asked == AskedFrom::Orao).then_some(t.orao_request);
        let i = self.commit_orao_ix(n, latest);
        self.send_admin(&[i])
    }

    pub fn ask_orao_ix(
        &self,
        n: u64,
        request: APk,
        treasury: APk,
        max_lamports: u64,
    ) -> Instruction {
        ix(
            accounts::AskOrao {
                payer: a(self.admin.pubkey()),
                tournament: tournament_pda(n),
                network_state: orao_network_state(),
                treasury,
                request,
                orao_program: orao_program(),
                system_program: anchor_lang::system_program::ID,
            },
            instruction::AskOrao { n, max_lamports },
            vec![],
        )
    }

    /// Creates ORAO's request for the latest candidate.
    pub fn ask_orao(&mut self, n: u64) -> Result<(), FailedTransactionMetadata> {
        let request = self.tournament(n).orao_request;
        let i = self.ask_orao_ix(n, request, orao_treasury(), MAX_ASK_LAMPORTS);
        self.send_admin(&[i])
    }

    /// Anyone draws with ORAO's answer in `request`.
    pub fn draw_from_orao_with(
        &mut self,
        n: u64,
        request: APk,
    ) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::DrawFromOrao {
                tournament: tournament_pda(n),
                request,
            },
            instruction::DrawFromOrao { n },
            vec![],
        );
        self.send_admin(&[i])
    }

    pub fn draw_from_orao(&mut self, n: u64) -> Result<(), FailedTransactionMetadata> {
        let request = self.tournament(n).orao_request;
        self.draw_from_orao_with(n, request)
    }

    /// ORAO's three signers answer the latest candidate with `answer` (written as ORAO would).
    pub fn orao_answers(&mut self, n: u64, answer: [u8; 64]) {
        let t = self.tournament(n);
        self.put_orao_request(t.orao_request, orao_fulfilled(t.orao_seed, answer));
    }

    /// ORAO's request for the latest candidate exists but is still waiting for signatures.
    pub fn orao_pending(&mut self, n: u64) {
        let t = self.tournament(n);
        self.put_orao_request(t.orao_request, orao_pending_data(t.orao_seed));
    }

    pub fn put_orao_request(&mut self, at: APk, data: Vec<u8>) {
        self.put_owned(at, data, orao_program());
    }

    pub fn put_owned(&mut self, at: APk, data: Vec<u8>, owner: APk) {
        let lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        self.svm
            .set_account(
                s(at),
                Account {
                    lamports,
                    data,
                    owner: s(owner),
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .expect("set account");
    }

    /// The point prize number `number` landed on.
    pub fn point(&self, n: u64, number: u32) -> u64 {
        let t = self.tournament(n);
        point_of(n, &t.randomness, number, t.total_txp)
    }

    /// Which of `accounts` holds point `t` of Tournament `n`'s line.
    pub fn covering(&self, n: u64, t: u64, accounts: &[APk]) -> APk {
        *accounts
            .iter()
            .find(|k| self.txp(n, **k).is_some_and(|r| r.covers(t)))
            .expect("a record covers the point")
    }

    /// The prize number of big prize `prize` (0 grand).
    pub fn big_number(&self, n: u64, prize: u8) -> u32 {
        let plan = self.tournament(n).plan.plan();
        let which = if prize == 0 {
            Prize::Grand
        } else {
            Prize::Big(prize - 1)
        };
        plan.number(which).expect("a promised prize")
    }

    pub fn small_number(&self, n: u64, k: u32) -> u32 {
        self.tournament(n)
            .plan
            .plan()
            .number(Prize::Small(k))
            .expect("a promised prize")
    }

    pub fn resolve_big_with(
        &mut self,
        n: u64,
        prize: u8,
        record: Option<APk>,
    ) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::ResolveBig {
                tournament: tournament_pda(n),
                record: record.map(|k| record_pda(n, k)),
            },
            instruction::ResolveBig { n, prize },
            vec![],
        );
        self.send_admin(&[i])
    }

    /// Resolves big prize `prize` with the record of `accounts` covering its point.
    pub fn resolve_big(
        &mut self,
        n: u64,
        prize: u8,
        accounts: &[APk],
    ) -> Result<(), FailedTransactionMetadata> {
        let number = self.big_number(n, prize);
        let holder = self.covering(n, self.point(n, number), accounts);
        self.resolve_big_with(n, prize, Some(holder))
    }

    /// Creates `wallet`'s canonical USDO account, paid by `funder` (idempotent).
    pub fn create_ata_ix(&self, funder: APk, wallet: APk) -> Instruction {
        Instruction {
            program_id: s(ATA_PROGRAM),
            accounts: vec![
                AccountMeta::new(s(funder), true),
                w(usdo_ata(wallet)),
                r(wallet),
                r(usdo_mint()),
                r(anchor_lang::system_program::ID),
                r(TOKEN_PROGRAM_ID),
            ],
            data: vec![1],
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn claim_big_ix(
        &self,
        n: u64,
        prize: u8,
        payer: APk,
        wallet: APk,
        kyc: APk,
        nullifier: [u8; 32],
        expiry: i64,
        recipient: APk,
    ) -> Instruction {
        ix(
            accounts::ClaimBig {
                payer,
                wallet,
                kyc,
                config: config_pda(),
                tournament: tournament_pda(n),
                account: account_pda(&wallet),
                kyc_claim: kyc_claim_pda(n, &nullifier),
                pool: pool_pda(n),
                recipient,
                authority: authority_pda(),
                token_program: TOKEN_PROGRAM_ID,
                system_program: anchor_lang::system_program::ID,
            },
            instruction::ClaimBig {
                n,
                prize,
                nullifier,
                expiry,
            },
            vec![],
        )
    }

    /// `p` claims big prize `prize` with the KYC key's co-signature, a sponsor paying.
    pub fn claim_big(
        &mut self,
        n: u64,
        prize: u8,
        p: &Person,
        nullifier: [u8; 32],
    ) -> Result<(), FailedTransactionMetadata> {
        let expiry = self.now() + 600;
        let create = self.create_ata_ix(a(self.admin.pubkey()), p.key);
        let claim = self.claim_big_ix(
            n,
            prize,
            a(self.admin.pubkey()),
            p.key,
            a(self.kyc.pubkey()),
            nullifier,
            expiry,
            usdo_ata(p.key),
        );
        let (wallet, kyc) = (p.kp.insecure_clone(), self.kyc.insecure_clone());
        let admin = self.admin.insecure_clone();
        self.send(&[create, claim], &admin, &[&wallet, &kyc])
    }

    pub fn void_big(
        &mut self,
        n: u64,
        prize: u8,
        by: &Keypair,
    ) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::VoidBig {
                admin: a(by.pubkey()),
                config: config_pda(),
                tournament: tournament_pda(n),
            },
            instruction::VoidBig { n, prize },
            vec![],
        );
        self.send(&[i], by, &[])
    }

    /// `pay_small` for prize `k` with the record of `holder` (a TesoroAccount key) whose wallet is
    /// `wallet`, paid by `payer`. With `create_ata`, the payer also creates the wallet's account.
    pub fn pay_small_ix(&self, n: u64, k: u32, holder: APk, wallet: Option<APk>) -> Instruction {
        ix(
            accounts::PaySmall {
                config: config_pda(),
                tournament: tournament_pda(n),
                record: record_pda(n, holder),
                account: holder,
                pool: pool_pda(n),
                recipient: wallet.map(usdo_ata),
                rollover: rollover(),
                authority: authority_pda(),
                token_program: TOKEN_PROGRAM_ID,
            },
            instruction::PaySmall { n, prize: k },
            vec![],
        )
    }

    /// Pays small prize `k`, found among `accounts`, by `payer` (who creates the ATA if needed).
    pub fn pay_small(
        &mut self,
        n: u64,
        k: u32,
        accounts: &[APk],
        payer: &Keypair,
    ) -> Result<(), FailedTransactionMetadata> {
        let number = self.small_number(n, k);
        let holder = self.covering(n, self.point(n, number), accounts);
        let record = self.txp(n, holder).expect("record");
        let wallet = self.load::<TesoroAccount>(holder).authority;
        let mut ixs = vec![];
        let recipient = (!record.excluded).then_some(wallet);
        if recipient.is_some() {
            ixs.push(self.create_ata_ix(a(payer.pubkey()), wallet));
        }
        ixs.push(self.pay_small_ix(n, k, holder, recipient));
        self.send(&ixs, payer, &[])
    }

    pub fn roll_over(&mut self, n: u64) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::RollOver {
                config: config_pda(),
                tournament: tournament_pda(n),
                pool: pool_pda(n),
                rollover: rollover(),
                authority: authority_pda(),
                token_program: TOKEN_PROGRAM_ID,
            },
            instruction::RollOver { n },
            vec![],
        );
        self.send_admin(&[i])
    }

    pub fn close_tournament(&mut self, n: u64) -> Result<(), FailedTransactionMetadata> {
        let i = ix(
            accounts::CloseTournament {
                payer: self.tournament(n).payer,
                config: config_pda(),
                tournament: tournament_pda(n),
                pool: pool_pda(n),
                rollover: rollover(),
                authority: authority_pda(),
                token_program: TOKEN_PROGRAM_ID,
            },
            instruction::CloseTournament { n },
            vec![],
        );
        self.send_admin(&[i])
    }

    pub fn close_record(&mut self, n: u64, account: APk) -> Result<(), FailedTransactionMetadata> {
        let record = self.txp(n, account).expect("record");
        let i = ix(
            accounts::CloseRecord {
                payer: record.payer,
                tournament: tournament_pda(n),
                record: record_pda(n, account),
            },
            instruction::CloseRecord { n },
            vec![],
        );
        self.send_admin(&[i])
    }

    pub fn close_shard(&mut self, n: u64, k: u8) -> Result<(), FailedTransactionMetadata> {
        let shard: TxpShard = self.load(shard_pda(n, k).0);
        let i = ix(
            accounts::CloseShard {
                payer: shard.payer,
                tournament: tournament_pda(n),
                shard: shard_pda(n, k).0,
            },
            instruction::CloseShard { n, k },
            vec![],
        );
        self.send_admin(&[i])
    }

    /// Writes a TXP record of `txp` for `account` in Tournament `n` (and counts it in its shard),
    /// standing in for many Players' wins: tests at the spec's scale would otherwise play
    /// thousands of Matches.
    pub fn crowd_record(&mut self, n: u64, account: APk, txp: u64) {
        let (record_key, bump) = txp_record_pda(n, &account);
        let record = TxpRecord {
            bump,
            n,
            account,
            txp,
            sealed_start: 0,
            sealed: false,
            excluded: false,
            payer: a(self.admin.pubkey()),
        };
        self.put_program_account(record_key, &record, TxpRecord::SPACE);
        let k = tesoro_core::ledger::shard_of(&account.to_bytes());
        let (shard_key, shard_bump) = shard_pda(n, k);
        let mut shard = if self.exists(shard_key) {
            self.load::<TxpShard>(shard_key)
        } else {
            TxpShard {
                bump: shard_bump,
                n,
                index: k,
                records: 0,
                total_txp: 0,
                sealed: 0,
                payer: a(self.admin.pubkey()),
            }
        };
        shard.records += 1;
        shard.total_txp += txp;
        self.put_program_account(shard_key, &shard, TxpShard::SPACE);
    }

    fn put_program_account<T: anchor_lang::AccountSerialize>(
        &mut self,
        key: APk,
        value: &T,
        space: usize,
    ) {
        let mut data = Vec::with_capacity(space);
        value.try_serialize(&mut data).expect("serialize");
        data.resize(space, 0);
        let lamports = self.svm.minimum_balance_for_rent_exemption(space);
        self.svm
            .set_account(
                s(key),
                Account {
                    lamports,
                    data,
                    owner: s(tesoro_core::ID),
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .expect("set account");
    }

    /// Pays `amount` USDO into Tournament `n`'s Pool as purchases would have (the Reserve keeps
    /// backing the supply).
    pub fn fund_pool(&mut self, n: u64, amount: u64) {
        self.mint_into(pool_pda(n), amount);
    }

    /// Puts `amount` USDO in the Rollover as earlier Tournaments would have left it.
    pub fn fund_rollover(&mut self, amount: u64) {
        self.mint_into(rollover(), amount);
    }

    fn mint_into(&mut self, account: APk, amount: u64) {
        let supply = self.supply();
        put_mint(&mut self.svm, usdo_mint(), authority_pda(), supply + amount);
        let held = self.token(account);
        put_token(
            &mut self.svm,
            account,
            usdo_mint(),
            authority_pda(),
            held + amount,
        );
        let (usdc, reserve_held) = (self.usdc_mint, self.token(reserve()));
        put_token(
            &mut self.svm,
            reserve(),
            usdc,
            authority_pda(),
            reserve_held + amount,
        );
    }

    /// USDO supply, Reserve and fee account: the draw moves USDO between accounts and never
    /// mints, burns or charges a fee, so these never change.
    pub fn supply_reserve_fees(&self) -> [u64; 3] {
        [
            self.supply(),
            self.token(reserve()),
            self.token(self.fee_account),
        ]
    }
}
