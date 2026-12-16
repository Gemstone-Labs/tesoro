import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import anchor from "@coral-xyz/anchor";
import { Keypair, PublicKey, VersionedTransaction, type AccountInfo, type TransactionInstruction } from "@solana/web3.js";
import { coreIx } from "../../app/src/lib/chain/core-ix.ts";
import { encodeWith } from "../../app/src/lib/chain/core/idl-fixture.ts";
import { openTournamentIx } from "../../app/src/lib/chain/core/ix.ts";
import { ORAO_NETWORK_STATE, ORAO_PROGRAM_ID, oraoNetworkStateData, oraoTreasury } from "../../app/src/lib/chain/core/orao.ts";
import { CORE_ID, accountPda, authorityPda, configPda, inviteGatePda, poolPda, reservePda, rolloverPda, shardOf, shardPda, txpRecordPda, usdoMintPda } from "../../app/src/lib/chain/core/pdas.ts";
import { TOKEN_PROGRAM_ID, ataOf, tokenAmount } from "../../app/src/lib/chain/core/token.ts";
import { VRF_PROGRAM_ID } from "../../app/src/lib/chain/core/tournament-ix.ts";
import { compileTx } from "../../app/src/lib/chain/tx-fit.ts";

/**
 * tesoro_core in LiteSVM for the keeper's `node --test` suites: the real program (`target/deploy/tesoro_core.so`, or
 * TESORO_CORE_SO), MagicBlock's VRF program as a no-op (the test forges its callback with the scoped identity, as the Rust
 * suites do), and ORAO either as a no-op or, when ORAO_SO and ORAO_NETWORK_STATE_BIN point at ORAO's devnet build and network
 * state, as itself. ORAO's binary is closed source and is never committed. Uses the app's `litesvm` package.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");
export const CORE_SO = process.env.TESORO_CORE_SO ?? join(repo, "target/deploy/tesoro_core.so");
export const coreBuilt = () => existsSync(CORE_SO);
const NOOP_SO = join(repo, "app/src/games/railcar/test-programs/noop.so");
export const ORAO_SO = process.env.ORAO_SO;
const ORAO_STATE = process.env.ORAO_NETWORK_STATE_BIN;
export const realOrao = () => !!ORAO_SO && existsSync(ORAO_SO) && !!ORAO_STATE && existsSync(ORAO_STATE);

const UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const CORE_PROGRAM_DATA = PublicKey.findProgramAddressSync([CORE_ID.toBuffer()], UPGRADEABLE)[0];
const SLOT_HASHES = new PublicKey("SysvarS1otHashes111111111111111111111111111");
const SOL = 1_000_000_000n;
export const USDO = 1_000_000n;

interface Inner {
  addProgramWithLoader(id: Uint8Array, bytes: Uint8Array, loader: Uint8Array): void;
  addProgram(id: Uint8Array, bytes: Uint8Array): void;
  airdrop(k: Uint8Array, lamports: bigint): unknown;
  expireBlockhash(): void;
  latestBlockhash(): string;
  setClock(c: unknown): void;
  getAccount(k: Uint8Array): { lamports(): bigint; data(): Uint8Array; owner(): Uint8Array; executable(): boolean } | null;
  setAccount(k: Uint8Array, a: unknown): void;
  sendVersionedTransaction(bytes: Uint8Array): { logs?(): string[]; meta?(): { logs(): string[] }; err?(): unknown };
}
type Lib = { LiteSVM: new () => { withSigverify(v: boolean): { inner: Inner } }; Clock: new (...a: bigint[]) => unknown; Account: new (lamports: bigint, data: Uint8Array, owner: Uint8Array, executable: boolean, rentEpoch: bigint) => unknown };

const loadLib = (): Lib => createRequire(join(repo, "app/package.json"))("litesvm") as Lib;

function mintData(authority: PublicKey): Uint8Array {
  const d = Buffer.alloc(82);
  d.writeUInt32LE(1, 0);
  authority.toBuffer().copy(d, 4);
  d[44] = 6;
  d[45] = 1;
  return d;
}

function tokenData(mint: PublicKey, owner: PublicKey, amount: bigint): Uint8Array {
  const d = Buffer.alloc(165);
  mint.toBuffer().copy(d, 0);
  owner.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  d[108] = 1;
  return d;
}

export interface Settings {
  tournamentSecs: number;
  sealGraceSecs: number;
  reviewSecs: number;
  claimSecs: number;
  maxPayoutPerTxp: bigint;
}

export const SHORT: Settings = { tournamentSecs: 3_600, sealGraceSecs: 60, reviewSecs: 600, claimSecs: 7_200, maxPayoutPerTxp: 19_000n };

export interface Player {
  wallet: Keypair;
  account: PublicKey;
}

/** A tesoro_core chain in LiteSVM with the clock under the test's control. */
export class CoreSvm {
  admin = Keypair.generate();
  kyc = Keypair.generate();
  usdcMint = new PublicKey(new Uint8Array(32).fill(0x55));
  feeAccount = new PublicKey(new Uint8Array(32).fill(0xfe));
  now = 1_800_000_000;
  /** Every TXP record the test wrote, by Tournament. */
  recordKeys = new Map<bigint, PublicKey[]>();
  /** Every transaction that landed, oldest first, with the accounts it named and its logs. */
  landed: { signature: string; keys: string[]; logs: string[]; at: number }[] = [];
  private constructor(
    private lib: Lib,
    private inner: Inner,
  ) {}

  static create(o: { settings?: Settings; backupOrao?: boolean } = {}): CoreSvm {
    const w = CoreSvm.beforeSetup();
    w.initialize(o.settings ?? SHORT, !!o.backupOrao);
    return w;
  }

  static beforeSetup(mint?: PublicKey): CoreSvm {
    const lib = loadLib();
    const w = new CoreSvm(lib, new lib.LiteSVM().withSigverify(false).inner);
    w.inner.addProgramWithLoader(CORE_ID.toBytes(), readFileSync(CORE_SO), UPGRADEABLE.toBytes());
    w.setUpgradeAuthority(w.admin.publicKey);
    const noop = readFileSync(NOOP_SO);
    w.inner.addProgram(VRF_PROGRAM_ID.toBytes(), noop);
    if (realOrao()) {
      w.inner.addProgram(ORAO_PROGRAM_ID.toBytes(), readFileSync(ORAO_SO!));
      w.set(ORAO_NETWORK_STATE, { data: readFileSync(ORAO_STATE!), owner: ORAO_PROGRAM_ID });
    } else {
      w.inner.addProgram(ORAO_PROGRAM_ID.toBytes(), noop);
      w.set(ORAO_NETWORK_STATE, { data: oraoNetworkStateData(Keypair.generate().publicKey), owner: ORAO_PROGRAM_ID });
    }
    // ORAO pays its fee into the treasury, which must already hold its rent.
    w.airdrop(oraoTreasury(w.info(ORAO_NETWORK_STATE))!, SOL);
    w.airdrop(w.admin.publicKey, 1_000n * SOL);
    w.setTime(w.now);
    if (mint) w.usdcMint = mint;
    w.set(w.usdcMint, { data: mintData(w.admin.publicKey), owner: TOKEN_PROGRAM_ID });
    return w;
  }

  /** Names core's upgrade authority, the only key that may create Config. */
  setUpgradeAuthority(authority: PublicKey) {
    const pd = this.info(CORE_PROGRAM_DATA)!;
    const data = Buffer.from(pd.data);
    data[12] = 1;
    authority.toBuffer().copy(data, 13);
    this.set(CORE_PROGRAM_DATA, { data, owner: UPGRADEABLE, lamports: BigInt(pd.lamports) });
  }

  private initialize(s: Settings, backup: boolean) {
    this.set(this.feeAccount, { data: tokenData(this.usdcMint, this.admin.publicKey, 0n), owner: TOKEN_PROGRAM_ID });
    const init = coreIx(
      "initialize_config",
      { admin: this.admin.publicKey, config: configPda(), authority: authorityPda(), usdc_mint: this.usdcMint, usdo_mint: usdoMintPda(), reserve: reservePda(), rollover: rolloverPda(), fee_account: this.feeAccount, program_data: CORE_PROGRAM_DATA },
      {
        settings: {
          purchase_fee_bps: 1_500,
          cashout_fee_bps: 500,
          prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: 100n * USDO, max_small: 4_096 },
          max_payout_per_txp: s.maxPayoutPerTxp,
          tournament_secs: BigInt(s.tournamentSecs),
          seal_grace_secs: BigInt(s.sealGraceSecs),
          review_secs: BigInt(s.reviewSecs),
          claim_secs: BigInt(s.claimSecs),
        },
        kyc_authority: this.kyc.publicKey,
      },
    );
    const ixs = [init];
    if (backup) ixs.push(coreIx("set_backup_vrf", { admin: this.admin.publicKey, config: configPda() }, { backup: { Orao: {} } }));
    this.send(ixs, this.admin);
  }

  // ---- Accounts ----

  airdrop(k: PublicKey, lamports: bigint) {
    this.inner.airdrop(k.toBytes(), lamports);
  }
  set(k: PublicKey, a: { data: Uint8Array; owner: PublicKey; lamports?: bigint }) {
    this.inner.setAccount(k.toBytes(), new this.lib.Account(a.lamports ?? 10_000_000n, a.data, a.owner.toBytes(), false, 0n));
  }
  info(k: PublicKey): AccountInfo<Buffer> | null {
    const a = this.inner.getAccount(k.toBytes());
    if (!a || a.lamports() === 0n) return null;
    return { data: Buffer.from(a.data()), owner: new PublicKey(a.owner()), lamports: Number(a.lamports()), executable: a.executable(), rentEpoch: 0 };
  }
  lamports(k: PublicKey): bigint {
    return BigInt(this.info(k)?.lamports ?? 0);
  }
  /** What the keeper's reads take. */
  reader() {
    return { getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => this.info(k)) };
  }
  usdo(wallet: PublicKey): bigint {
    return tokenAmount(this.info(ataOf(wallet, usdoMintPda())));
  }
  rollover(): bigint {
    return tokenAmount(this.info(rolloverPda()));
  }
  pool(n: bigint): bigint {
    return tokenAmount(this.info(poolPda(n)));
  }

  // ---- Time ----

  setTime(ts: number) {
    this.now = ts;
    // The slot follows the clock; the newest slot hash changes with it (commit_orao hashes it into ORAO's seed).
    this.inner.setClock(new this.lib.Clock(BigInt(ts), 0n, 0n, 0n, BigInt(ts)));
    const d = Buffer.alloc(8 + 40);
    d.writeBigUInt64LE(1n, 0);
    d.writeBigUInt64LE(BigInt(ts), 8);
    Buffer.from(new Uint8Array(32).map((_, i) => (ts * 31 + i) & 0xff)).copy(d, 16);
    this.set(SLOT_HASHES, { data: d, owner: new PublicKey("Sysvar1111111111111111111111111111111111111") });
  }

  // ---- Transactions ----

  /** Sends `ixs` paid by `payer`; throws with the program log on failure. Signatures are not checked. */
  send(ixs: TransactionInstruction[], payer: Keypair, units?: number): void {
    this.inner.expireBlockhash();
    const tx: VersionedTransaction = compileTx(payer.publicKey, this.inner.latestBlockhash(), ixs, units ? { units } : {});
    tx.sign([payer]);
    this.sendSigned(tx);
  }

  blockhash(): string {
    this.inner.expireBlockhash();
    return this.inner.latestBlockhash();
  }

  /** Sends a transaction already signed by everyone it needs (signatures are not checked here, but must be in place). */
  sendSigned(tx: VersionedTransaction): void {
    const r = this.inner.sendVersionedTransaction(tx.serialize());
    const logs = r.meta ? r.meta().logs() : (r.logs?.() ?? []);
    if (r.err?.()) throw new Error(`transaction failed: ${String(r.err())}\n${logs.join("\n")}`);
    this.landed.push({ signature: anchor.utils.bytes.bs58.encode(tx.signatures[0]), keys: tx.message.staticAccountKeys.map((k) => k.toBase58()), logs, at: this.now });
  }

  /** The chain as the Tournament history reads it: each account's transactions, newest first, and their logs. */
  historyChain() {
    return {
      signatures: async (address: PublicKey, until: string | null) => {
        const mine = this.landed.filter((t) => t.keys.includes(address.toBase58())).reverse().map((t) => t.signature);
        return until ? mine.slice(0, mine.indexOf(until)) : mine;
      },
      transaction: async (signature: string) => {
        const i = this.landed.findIndex((t) => t.signature === signature);
        return i < 0 ? null : { slot: i + 1, blockTime: this.landed[i].at, err: null, logs: this.landed[i].logs };
      },
    };
  }

  // ---- Players and TXP ----

  fundUsdc(wallet: PublicKey, amount: bigint) {
    this.set(ataOf(wallet, this.usdcMint), { data: tokenData(this.usdcMint, wallet, amount), owner: TOKEN_PROGRAM_ID });
  }

  /** A wallet with SOL and a Tesoro Account. */
  player(): Player {
    const wallet = Keypair.generate();
    this.airdrop(wallet.publicKey, 10n * SOL);
    const account = accountPda(wallet.publicKey);
    this.send([coreIx("create_account", { authority: wallet.publicKey, account, invite_gate: inviteGatePda(), payer: wallet.publicKey, sponsor: null })], wallet);
    return { wallet, account };
  }

  /**
   * Gives Tournament `n` its TXP as settles would have (records and shards written directly, as the Rust main seam writes its
   * crowd) and puts `pool` USDO in its Pool. `payer` stands for whoever paid the records' rent.
   */
  async credit(n: bigint, txp: { account: PublicKey; txp: bigint }[], pool: bigint, payer: PublicKey) {
    const shards = new Map<number, { records: bigint; total: bigint }>();
    const keys = this.recordKeys.get(n) ?? [];
    for (const r of txp) {
      const [address, bump] = PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("txp"), u64(n), r.account.toBuffer()], CORE_ID);
      this.set(address, { data: await encodeWith("TxpRecord", { bump, n: new anchor.BN(n.toString()), account: r.account, txp: new anchor.BN(r.txp.toString()), payer }), owner: CORE_ID, lamports: 1_580_000n });
      keys.push(address);
      const k = shardOf(r.account);
      const s = shards.get(k) ?? { records: 0n, total: 0n };
      shards.set(k, { records: s.records + 1n, total: s.total + r.txp });
    }
    this.recordKeys.set(n, keys);
    for (const [k, s] of shards) {
      const [address, bump] = PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("tshard"), u64(n), Buffer.from([k])], CORE_ID);
      if (!address.equals(shardPda(n, k))) throw new Error("shard address");
      this.set(address, { data: await encodeWith("TxpShard", { bump, n: new anchor.BN(n.toString()), index: k, records: new anchor.BN(s.records.toString()), total_txp: new anchor.BN(s.total.toString()), payer }), owner: CORE_ID, lamports: 1_400_000n });
    }
    const p = this.info(poolPda(n))!;
    const data = Buffer.from(p.data);
    data.writeBigUInt64LE(pool, 64);
    this.set(poolPda(n), { data, owner: TOKEN_PROGRAM_ID, lamports: BigInt(p.lamports) });
  }

  /** The TXP record addresses of Tournament `n` that still exist (the scan the keeper does with getProgramAccounts). */
  records(n: bigint): PublicKey[] {
    return (this.recordKeys.get(n) ?? []).filter((k) => this.info(k));
  }

  /** Opens Tournament `n` directly (tests that do not run the keeper's open step). */
  open(n: bigint) {
    this.send([openTournamentIx(n, this.admin.publicKey, { usdoMint: usdoMintPda() })], this.admin);
  }

  txpRecord = (n: bigint, account: PublicKey) => txpRecordPda(n, account);
}

const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
