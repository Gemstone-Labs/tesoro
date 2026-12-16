/**
 * A Railcar ride end to end in LiteSVM on the paid-entry core, driven by the app's own builders and the shared many-seat
 * planner: five Players with 1 Gema entries board a car, it departs, the ride runs (Jumps, a signal at Impact), Railcar's
 * `reveal_ride` and `finalize` send core the result, and the finish flow pays what is left (refund pages, closes). The worked
 * example must give 151 / 62 / 37 TXP to the last three off, read from their TXP records, and burn every entry.
 *
 * Needs the built programs (`pnpm build:programs --throwaway-keys`): `target/deploy/{tesoro_core,railcar}.so`, or the
 * directory in RAILCAR_SO_DIR. Skipped when they are missing.
 *
 * Stand-ins, as the Rust ride tests (programs/railcar/tests/ride.rs) use them: one LiteSVM is both base and rollup; the
 * magic, permission and VRF programs accept anything (`test-programs/noop.so`); the Vault is written as `init_vault`
 * would; the VRF callback is signed by its scoped identity directly; a commit is base keeping the Table's bytes, and
 * `reveal_ride` and `finalize` read them owned by the delegation program.
 *
 * Every transaction is compiled by the app's one size rule (`lib/chain/tx-size`) with no lookup table: one over 1,232 B or
 * 64 accounts fails the test, naming its instructions.
 */
import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { DELEGATION_PROGRAM_ID, PERMISSION_PROGRAM_ID } from "@magicblock-labs/ephemeral-rollups-sdk";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction, VersionedTransaction, type AccountInfo } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { coreIx } from "../../lib/chain/core-ix";
import { accountPda, configPda as coreConfigPda, gameRecordPda, protectionsPda, txpRecordPda } from "../../lib/chain/core/pdas";
import { openTournamentIx } from "../../lib/chain/core/ix";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import railcarIdl from "../../lib/chain/idl/railcar.json";
import { joinSeatIx, stepOffIx } from "../../lib/chain/many-seat";
import { loadCar } from "../../lib/chain/many-seat-plan";
import { checkedV0, instructionName, messageSize, type TxSize } from "../../lib/chain/tx-size";
import { fits, type Reader } from "../../lib/chain/tx-fit";
import { decodeMatchRecords, type InnerInstruction } from "../../server/history/events";
import { RAILCAR_PROGRAM_ID, checkDepartureIx, configPda, decodeCarAccount, decodeConfig, decodeTable, jumpIx, openCarIx, railcarIx, signalIx, startRideIx, tablePda, vaultPda, carPda } from "./chain";
import { passedOver21 } from "./pass-over.fixture";
import { loadQueueCar } from "./queue-car";
import { finishRide } from "./finish";
import { ride } from "./engine";
import { railcarTxp } from "../../lib/tournament/rules";

const ROOT = join(process.cwd(), "..");
const SO_DIR = process.env.RAILCAR_SO_DIR ?? join(ROOT, "target/deploy");
const BUILT = existsSync(join(SO_DIR, "tesoro_core.so")) && existsSync(join(SO_DIR, "railcar.so"));

const CORE = new PublicKey((coreIdl as { address: string }).address);
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const MAGIC = new PublicKey("Magic11111111111111111111111111111111111111");
const VRF = new PublicKey("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
const USDC_MINT = new PublicKey(new Uint8Array(32).fill(0x55));
const FEE_ACCOUNT = new PublicKey(new Uint8Array(32).fill(0xfe));
const SOL = 1_000_000_000n;
const ONE_GEMA = 1_000_000n;
const START = 20n * ONE_GEMA;
const COUNTDOWN_SECS = 30;
const T0 = 1_000_000;
const SLOT0 = 5_000_000n;
const SPS = 100n;

const corePda = (...seeds: (string | Buffer)[]) => PublicKey.findProgramAddressSync([Buffer.from("v2"), ...seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : s))], CORE)[0];
const programData = (program: PublicKey) => PublicKey.findProgramAddressSync([program.toBuffer()], UPGRADEABLE)[0];
const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
const cu = (units: number) => ComputeBudgetProgram.setComputeUnitLimit({ units });

interface Person {
  kp: Keypair;
  key: PublicKey;
  account: PublicKey;
}

// The worked example's riders, by seat.
const [BEN, CY, DEE] = [1, 2, 3];

type Acct = { lamports: number; data: Uint8Array; owner: PublicKey; executable: boolean };
type Lite = typeof import("litesvm");
interface Inner {
  addProgramWithLoader(id: Uint8Array, bytes: Uint8Array, loader: Uint8Array): void;
  addProgram(id: Uint8Array, bytes: Uint8Array): void;
  airdrop(k: Uint8Array, lamports: bigint): unknown;
  expireBlockhash(): void;
  latestBlockhash(): string;
  setClock(c: unknown): void;
  getAccount(k: Uint8Array): { lamports(): bigint; data(): Uint8Array; owner(): Uint8Array; executable(): boolean } | null;
  setAccount(k: Uint8Array, a: unknown): void;
  simulateVersionedTransaction(bytes: Uint8Array): { meta(): { computeUnitsConsumed(): bigint }; err?(): unknown; postAccounts?(): { address: Uint8Array; account(): { lamports(): bigint } }[] };
  sendVersionedTransaction(bytes: Uint8Array): { logs?(): string[]; meta?(): { logs(): string[] }; err?(): unknown; innerInstructions?(): { instruction(): { programIdIndex(): number; accounts(): Uint8Array; data(): Uint8Array } }[][]; computeUnitsConsumed?(): bigint };
}

/**
 * LiteSVM driven through its native object with web3.js bytes (litesvm 1.x speaks @solana/kit; the app's builders make
 * web3.js instructions). Every account read is copied while the native object is held.
 */
class Svm {
  constructor(
    private lib: Lite,
    private inner: Inner,
  ) {}
  static async create(): Promise<Svm> {
    const lib = await import("litesvm");
    return new Svm(lib, (new lib.LiteSVM().withSigverify(false) as unknown as { inner: Inner }).inner);
  }
  addUpgradeable(id: PublicKey, bytes: Uint8Array) {
    this.inner.addProgramWithLoader(id.toBytes(), bytes, UPGRADEABLE.toBytes());
  }
  addProgram(id: PublicKey, bytes: Uint8Array) {
    this.inner.addProgram(id.toBytes(), bytes);
  }
  airdrop(k: PublicKey, lamports: bigint) {
    this.inner.airdrop(k.toBytes(), lamports);
  }
  expireBlockhash() {
    this.inner.expireBlockhash();
  }
  latestBlockhash() {
    return this.inner.latestBlockhash();
  }
  setClock(slot: bigint, ts: number) {
    this.inner.setClock(new this.lib.Clock(slot, 0n, 0n, 0n, BigInt(ts)));
  }
  get(k: PublicKey): Acct | null {
    const a = this.inner.getAccount(k.toBytes());
    if (!a) return null;
    return { lamports: Number(a.lamports()), data: Uint8Array.from(a.data()), owner: new PublicKey(Uint8Array.from(a.owner())), executable: a.executable() };
  }
  set(k: PublicKey, a: Acct) {
    this.inner.setAccount(k.toBytes(), new this.lib.Account(BigInt(a.lamports), a.data, a.owner.toBytes(), a.executable, 0n));
  }
  /** Compute units of a dry run, or null when it fails (as the app's `unitsOf` reads a simulation). */
  simulate(tx: VersionedTransaction): number | null {
    const r = this.inner.simulateVersionedTransaction(tx.serialize());
    return r.err ? null : Number(r.meta().computeUnitsConsumed());
  }
  /** A dry run as the sponsor's chain reports it: whether it failed, and what `watch` holds after it. */
  simulateWatch(tx: VersionedTransaction, watch: PublicKey): { err: unknown; lamports: bigint | null } {
    const r = this.inner.simulateVersionedTransaction(tx.serialize());
    if (r.err) return { err: r.err(), lamports: null };
    const post = r.postAccounts!().find((a) => new PublicKey(a.address).equals(watch));
    return { err: null, lamports: post ? post.account().lamports() : BigInt(this.get(watch)?.lamports ?? 0) };
  }
  /** `keys` resolves the message's account indexes (lookup tables included) for the inner instructions. */
  send(tx: VersionedTransaction, keys: (i: number) => PublicKey): { logs: string[]; err: unknown; inner: InnerInstruction[]; units: number } {
    const r = this.inner.sendVersionedTransaction(tx.serialize());
    const logs = r.meta ? r.meta().logs() : r.logs!();
    const inner = (r.innerInstructions?.() ?? []).flat().map((x) => {
      const c = x.instruction();
      return { programId: keys(c.programIdIndex()).toBase58(), accounts: Array.from(c.accounts(), (a) => keys(a).toBase58()), data: Uint8Array.from(c.data()) };
    });
    return { logs, err: r.err ? r.err() : null, inner, units: Number(r.computeUnitsConsumed?.() ?? 0n) };
  }
}


/** An SPL mint (6 decimals, authority `authority`) or token account, packed as the token program reads it. */
function mintData(authority: PublicKey): Buffer {
  const d = Buffer.alloc(82);
  d.writeUInt32LE(1, 0);
  authority.toBuffer().copy(d, 4);
  d[44] = 6;
  d[45] = 1;
  return d;
}
function tokenData(mint: PublicKey, owner: PublicKey, amount: bigint): Buffer {
  const d = Buffer.alloc(165);
  mint.toBuffer().copy(d, 0);
  owner.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  d[108] = 1;
  return d;
}

/** The LiteSVM world: tesoro_core and Railcar as the Rust ride tests set them up. */
class World {
  svm!: Svm;
  admin = Keypair.generate();
  ctl = Keypair.generate();
  operator = Keypair.generate();
  /** Calls and pays every step a page or the keeper sends. */
  relayer = Keypair.generate();
  committed = new Map<string, Uint8Array>();
  slot = SLOT0;
  now = T0;
  riders: Person[] = [];
  lastInner: InnerInstruction[] = [];
  sizes = new Map<string, TxSize>();
  allInner: InnerInstruction[][] = [];

  static async create(tables = 2): Promise<World> {
    const w = new World();
    w.svm = await Svm.create();
    w.svm.addUpgradeable(CORE, readFileSync(join(SO_DIR, "tesoro_core.so")));
    w.svm.addUpgradeable(RAILCAR_PROGRAM_ID, readFileSync(join(SO_DIR, "railcar.so")));
    const noop = readFileSync(join(__dirname, "test-programs/noop.so"));
    for (const id of [MAGIC, PERMISSION_PROGRAM_ID, VRF]) w.svm.addProgram(id, noop);
    for (const k of [w.admin, w.ctl, w.operator, w.relayer]) w.svm.airdrop(k.publicKey, 1_000n * SOL);
    w.setTime(T0);
    await w.setUp(tables);
    return w;
  }

  send(ixs: TransactionInstruction[], payer: Keypair, signers: Keypair[] = []): void {
    this.svm.expireBlockhash();
    const msg = checkedV0(payer.publicKey, this.svm.latestBlockhash(), ixs, []);
    const kind = ixs.map(instructionName).filter((n) => n !== "compute_budget").join(" + ");
    const size = messageSize(msg);
    if (size.bytes > (this.sizes.get(kind)?.bytes ?? 0)) this.sizes.set(kind, size);
    const tx = new VersionedTransaction(msg);
    const all = [payer, ...signers];
    const required = msg.staticAccountKeys.slice(0, msg.header.numRequiredSignatures);
    tx.sign(all.filter((k, i) => all.findIndex((x) => x.publicKey.equals(k.publicKey)) === i && required.some((s) => s.equals(k.publicKey))));
    const keys = msg.getAccountKeys();
    const res = this.svm.send(tx, (i) => keys.get(i)!);
    this.lastInner = res.inner;
    this.allInner.push(res.inner);
    if (res.err) throw new Error("transaction failed: " + String(res.err) + "\n" + res.logs.join("\n"));
  }

  simulate(ixs: TransactionInstruction[], payer: PublicKey): number | null {
    this.svm.expireBlockhash();
    return this.svm.simulate(new VersionedTransaction(checkedV0(payer, this.svm.latestBlockhash(), ixs, [])));
  }

  setClock(slot: bigint, ts: number) {
    this.slot = slot;
    this.now = ts;
    this.svm.setClock(slot, ts);
  }
  setTime(t: number) {
    this.setClock(SLOT0 + BigInt(Math.max(0, t - T0)) * SPS, t);
  }
  setSlot(slot: bigint) {
    this.setClock(slot, T0 + Number((slot - SLOT0) / SPS));
  }

  get(k: PublicKey) {
    return this.svm.get(k);
  }
  info(k: PublicKey): AccountInfo<Buffer> | null {
    const a = this.get(k);
    return a && a.lamports > 0 ? { data: Buffer.from(a.data), owner: a.owner, lamports: a.lamports, executable: a.executable, rentEpoch: 0 } : null;
  }
  reader(): Reader & { getMultipleAccountsInfo(keys: PublicKey[]): Promise<(AccountInfo<Buffer> | null)[]> } {
    return { many: async (keys) => keys.map((k) => this.info(k)), getMultipleAccountsInfo: async (keys) => keys.map((k) => this.info(k)) };
  }

  /** Core initialised (a USDC mint and fee account written directly), Tournament 1 open, Railcar registered, Listed and set up. */
  async setUp(tables: number) {
    const admin = this.admin;
    this.svm.set(USDC_MINT, { lamports: 1_000_000_000, data: mintData(admin.publicKey), owner: TOKEN, executable: false });
    this.svm.set(FEE_ACCOUNT, { lamports: 1_000_000_000, data: tokenData(USDC_MINT, admin.publicKey, 0n), owner: TOKEN, executable: false });
    const usdo = corePda("usdo");
    // The admin deployed core: only its upgrade authority creates the Config.
    const coreData = programData(CORE);
    const corePd = this.get(coreData)!;
    const coreBytes = Buffer.from(corePd.data);
    coreBytes[12] = 1;
    admin.publicKey.toBuffer().copy(coreBytes, 13);
    this.svm.set(coreData, { ...corePd, data: coreBytes });
    const init = coreIx(
      "initialize_config",
      { admin: admin.publicKey, config: corePda("config"), authority: corePda("authority"), usdc_mint: USDC_MINT, usdo_mint: usdo, reserve: corePda("reserve"), rollover: corePda("rollover"), fee_account: FEE_ACCOUNT, program_data: coreData },
      {
        settings: {
          purchase_fee_bps: 1_500,
          cashout_fee_bps: 500,
          prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: 100n * ONE_GEMA, max_small: 4_096 },
          max_payout_per_txp: 19_000n,
          tournament_secs: BigInt(365 * 24 * 3600),
          seal_grace_secs: 3600n,
          review_secs: 24n * 3600n,
          claim_secs: BigInt(30 * 24 * 3600),
        },
        kyc_authority: PublicKey.default,
      },
    );
    this.send([init, openTournamentIx(1n, admin.publicKey, { usdoMint: usdo })], admin);

    // The control key is Railcar's upgrade authority; core approves the build's hash.
    const pd = programData(RAILCAR_PROGRAM_ID);
    const acct = this.get(pd)!;
    const data = Buffer.from(acct.data);
    data[12] = 1;
    this.ctl.publicKey.toBuffer().copy(data, 13);
    let end = data.length;
    while (end > 45 && data[end - 1] === 0) end--;
    const hash = createHash("sha256").update(data.subarray(45, end)).digest();
    this.svm.set(pd, { ...acct, data });
    const gameRecord = gameRecordPda(RAILCAR_PROGRAM_ID);
    const authority = PublicKey.findProgramAddressSync([Buffer.from("authority")], RAILCAR_PROGRAM_ID)[0];
    this.send([coreIx("register_game", { payer: admin.publicKey, control: this.ctl.publicKey, game_program: RAILCAR_PROGRAM_ID, program_data: pd, game_record: gameRecord }, { settle_authority: authority })], admin, [this.ctl]);
    this.send([cu(1_400_000), coreIx("list_game", { admin: admin.publicKey, config: coreConfigPda(), game_record: gameRecord, game_program: RAILCAR_PROGRAM_ID, program_data: pd }, { listed_until: 4_000_000_000n, approved_hash: Array.from(hash) })], admin);

    this.send([railcarIx("set_config", { authority: this.ctl.publicKey, config: configPda(), program: RAILCAR_PROGRAM_ID, program_data: pd }, { operator: this.operator.publicKey, tables })], this.ctl);
    this.send([railcarIx("create_sponsor", { operator: this.operator.publicKey, config: configPda(), sponsor: PublicKey.findProgramAddressSync([Buffer.from("sponsor")], RAILCAR_PROGRAM_ID)[0] }, { lamports: SOL })], this.operator);
    for (let index = 0; index < tables; index++) {
      const table = tablePda(index);
      this.send([railcarIx("create_table", { operator: this.operator.publicKey, config: configPda(), table }, { index })], this.operator);
      // `init_vault` stand-in: the Vault exists, blank, and the Table says so.
      this.svm.set(vaultPda(table), { lamports: Number(SOL), data: await blankVault(table), owner: RAILCAR_PROGRAM_ID, executable: false });
      const t = this.get(table)!;
      const td = Buffer.from(t.data);
      td[8 + 15] = 1;
      this.svm.set(table, { ...t, data: td });
      this.committed.set(table.toBase58(), td);
    }
  }

  /** A Player with a Tesoro Account and 20 Gemas, the wallet as its own seat key. */
  rider(): Person {
    const kp = Keypair.generate();
    this.svm.airdrop(kp.publicKey, 100n * SOL);
    const account = accountPda(kp.publicKey);
    this.send([coreIx("create_account", { authority: kp.publicKey, account, invite_gate: corePda("invite_gate"), payer: kp.publicKey, sponsor: null })], kp);
    const usdc = Keypair.generate().publicKey;
    this.svm.set(usdc, { lamports: 2_000_000, data: tokenData(USDC_MINT, kp.publicKey, START), owner: TOKEN, executable: false });
    const cfg = decodeCoreConfig(this.get(coreConfigPda())!.data);
    this.send(
      [
        coreIx(
          "buy_gemas",
          { wallet: kp.publicKey, account, protections: protectionsPda(account), config: coreConfigPda(), tournament: corePda("tournament", u64(cfg.latestTournament)), pool: corePda("pool", u64(cfg.latestTournament)), source: usdc, reserve: corePda("reserve"), fee_account: FEE_ACCOUNT, usdo_mint: corePda("usdo"), authority: corePda("authority") },
          { amount: START, max_fee_bps: 10_000, pay_with: { Usdc: {} } },
        ),
      ],
      kp,
    );
    return { kp, key: kp.publicKey, account };
  }

  gemas(p: Person): bigint {
    const a = new BorshAccountsCoder(coreIdl as unknown as Idl).decode("TesoroAccount", Buffer.from(this.get(p.account)!.data)) as { gemas: BN };
    return BigInt(a.gemas.toString());
  }

  /** The TXP `p` holds in Tournament 1, read from its TXP record (0 without one). */
  txp(p: Person): bigint {
    const rec = this.get(txpRecordPda(1n, p.account));
    if (!rec || rec.lamports === 0) return 0n;
    const r = new BorshAccountsCoder(coreIdl as unknown as Idl).decode("TxpRecord", Buffer.from(rec.data)) as { txp: BN };
    return BigInt(r.txp.toString());
  }

  /** The Queue as a page boards: join the boarding car, or open the next one, with `check_departure` in the same transaction. */
  async board(p: Person): Promise<{ carNo: bigint; match: PublicKey }> {
    const conn = this.reader();
    const config = decodeConfig(this.info(configPda())!.data);
    const last = await loadQueueCar(conn, config);
    if (last?.loaded.car.stage === "boarding") {
      const { carNo, loaded } = last;
      const page = loaded.car.pages > 0 ? Math.max(0, loaded.car.pages - 1) : 0;
      this.send([joinSeatIx({ payer: p.key, player: p.key, seatSigner: p.key, car: loaded.car.address, game: RAILCAR_PROGRAM_ID, page, entry: ONE_GEMA }), checkDepartureIx(carNo, loaded.car.address)], p.kp);
      return { carNo, match: loaded.car.address };
    }
    const n = nextMatchOf(this.get(p.account)!.data);
    const open = openCarIx({ payer: p.key, opener: p.key, config, n });
    const match = open.keys.find((k) => k.pubkey.equals(corePda("match", p.account.toBuffer(), u64(n))))!.pubkey;
    this.send([open, joinSeatIx({ payer: p.key, player: p.key, seatSigner: p.key, car: match, game: RAILCAR_PROGRAM_ID, page: 0, entry: ONE_GEMA }), checkDepartureIx(config.nextCar, match)], p.kp);
    return { carNo: config.nextCar, match };
  }

  /** Boards `n` riders, the countdown runs out, a page departs the car, starts the ride and the VRF answers with `draw`. */
  async rideWith(n: number, draw: Uint8Array) {
    this.riders = Array.from({ length: n }, () => this.rider());
    let car = { carNo: 0n, match: PublicKey.default };
    for (const p of this.riders) car = await this.board(p);
    this.setTime(this.now + COUNTDOWN_SECS);
    this.send([checkDepartureIx(car.carNo, car.match)], this.relayer);
    expect((await loadCar(this.reader(), car.match))!.car.stage).toBe("departed");
    const carAcct = decodeCarAccount(this.info(carPda(car.carNo))!.data);
    const table = tablePda(carAcct.table);
    const loaded = (await loadCar(this.reader(), car.match))!;
    const held = decodeTable(this.get(table)!.data);
    const previous = held.phase !== "idle" && held.carNo !== car.carNo ? held.tesoroMatch : null;
    this.send([cu(1_400_000), startRideIx(this.relayer.publicKey, { carNo: car.carNo, table: carAcct.table, tesoroMatch: car.match }, loaded.car.pages, previous)], this.relayer);
    const reqNonce = Buffer.from(this.get(table)!.data).readBigUInt64LE(8 + 120);
    const request = PublicKey.findProgramAddressSync([Buffer.from("vrfreq"), table.toBuffer(), u64(reqNonce)], RAILCAR_PROGRAM_ID)[0];
    const identity = PublicKey.findProgramAddressSync([Buffer.from("identity"), RAILCAR_PROGRAM_ID.toBuffer()], VRF)[0];
    this.send([railcarIx("draw_callback", { vrf_program_identity: identity, table, vault: vaultPda(table), request }, { randomness: Array.from(draw) })], this.relayer);
    expect(decodeTable(this.get(table)!.data).phase).toBe("riding");
    return { ...car, table, tableIndex: carAcct.table };
  }

  rideSlot(table: PublicKey): bigint {
    return decodeTable(this.get(table)!.data).rideSlot;
  }

  /** Slot `secs` seconds into the ride on `table`. */
  at(table: PublicKey, secs: number) {
    this.setSlot(this.rideSlot(table) + BigInt(Math.round(secs * 100)));
  }

  /** A rollup step; a step that ends the ride is followed by the commit stand-in (base now holds the Table). */
  rollup(ixs: TransactionInstruction[], signer: Keypair, table: PublicKey) {
    this.send(ixs, signer);
    const data = this.get(table)!.data;
    if (decodeTable(data).phase === "over" && data[8 + 16] === 0) this.committed.set(table.toBase58(), Buffer.from(data));
  }

  jump(table: PublicKey, carNo: bigint, p: Person) {
    const t = decodeTable(this.get(table)!.data);
    const seat = t.seats.find((s) => s.account.equals(p.account))!;
    this.rollup([jumpIx(p.key, [0, 1].find((i) => tablePda(i).equals(table))!, carNo, seat.tableSeat)], p.kp, table);
  }

  /** The Impact slot is reached and a page signals: the ride is over and committed. */
  impact(table: PublicKey, tableIndex: number) {
    const vault = new BorshAccountsCoder(railcarIdl as unknown as Idl).decode("Vault", Buffer.from(this.get(vaultPda(table))!.data)) as { crash_ms: number };
    this.setSlot(this.rideSlot(table) + BigInt(Math.ceil(vault.crash_ms / 10)));
    this.rollup([signalIx(this.relayer.publicKey, tableIndex)], this.relayer, table);
    expect(decodeTable(this.get(table)!.data).phase).toBe("over");
  }

  /** Base's view of the Table (the committed bytes, owned by the delegation program) while `f` runs. */
  onBase<T>(table: PublicKey, f: () => T): T {
    const live = this.get(table)!;
    this.svm.set(table, { lamports: live.lamports, data: this.committed.get(table.toBase58())!, owner: DELEGATION_PROGRAM_ID, executable: false });
    try {
      return f();
    } finally {
      this.svm.set(table, live);
    }
  }

  /** The finish as a page sends it (finish.ts), the relayer calling every step: reveal, finalize, refund pages, closes. */
  async finish(car: { carNo: bigint; match: PublicKey; table: PublicKey }) {
    const finishTxs: InnerInstruction[][] = [];
    const result = await finishRide({
      read: this.reader(),
      caller: this.relayer.publicKey,
      carNo: car.carNo,
      match: car.match,
      now: this.now,
      committed: async () => {
        const t = decodeTable(this.committed.get(car.table.toBase58())!);
        return t.carNo === car.carNo && t.phase === "over" ? t : null;
      },
      fitsTx: (ixs) => fits(this.relayer.publicKey, [cu(1_400_000), ...ixs]),
      send: async (ixs, step) => {
        const go = () => this.send([cu(1_400_000), ...ixs], this.relayer);
        if (step === "finalize" || step === "reveal") this.onBase(car.table, go);
        else go();
        finishTxs.push(this.lastInner);
      },
    });
    return { ...result, finishTxs };
  }
}

const nextMatchOf = (accountData: Uint8Array): bigint => {
  const a = new BorshAccountsCoder(coreIdl as unknown as Idl).decode("TesoroAccount", Buffer.from(accountData)) as { next_match: BN };
  return BigInt(a.next_match.toString());
};
const decodeCoreConfig = (data: Uint8Array): { latestTournament: bigint } => {
  const c = new BorshAccountsCoder(coreIdl as unknown as Idl).decode("Config", Buffer.from(data)) as { latest_tournament: BN };
  return { latestTournament: BigInt(c.latest_tournament.toString()) };
};

/** A Table's Vault as `init_vault` writes it: blank, for no car yet. */
async function blankVault(table: PublicKey): Promise<Buffer> {
  const bump = PublicKey.findProgramAddressSync([Buffer.from("vault"), table.toBuffer()], RAILCAR_PROGRAM_ID)[1];
  return new BorshAccountsCoder(railcarIdl as unknown as Idl).encode("Vault", { version: 1, bump, table, car_no: new BN(0), ready: false, draw: new Array(32).fill(0), crash_ms: 0, screw_at_ms: 0, bolt_at_ms: 0, spark_at_ms: 0, false_screws: [0, 0, 0, 0], false_len: 0, slow_end_ms: 0, slow_total_ms: 0, press_count: 0, presses: new Array(101).fill(0), press_seat: new Array(101).fill(0), reserved: new Array(128).fill(0) });
}

/** A VRF output whose ride satisfies `want` (the Rust tests' search, with the TypeScript engine). */
function drawWhere(want: (r: ReturnType<typeof ride>) => boolean): Uint8Array {
  const M = (1n << 64n) - 1n;
  for (let i = 0n; i < 100_000n; i++) {
    const d = new Uint8Array(32);
    for (let k = 0n; k < 4n; k++) {
      let z = ((i * 4n + k + 1n) * 0x9e3779b97f4a7c15n) & M;
      z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M;
      z ^= z >> 31n;
      d.set(u64(z), Number(k) * 8);
    }
    if (want(ride(d))) return d;
  }
  throw new Error("no draw found");
}


const crashesAfter = (ms: number) => drawWhere((r) => r.crashMs >= ms);
const crashesBefore = (ms: number) => drawWhere((r) => r.crashMs < ms);

describe.skipIf(!BUILT)("a Railcar ride in LiteSVM on the paid-entry core, sent with the app's builders and the shared planner", () => {
  it("opens and boards car 22 with Config still naming the old Match of car 21", { timeout: 180_000 }, async () => {
    const w = await World.create();
    const f = await passedOver21();
    w.svm.set(f.match, f.rows.get(String(f.match))!);
    w.svm.set(configPda(), { ...w.get(configPda())!, data: f.rows.get(String(configPda()))!.data });
    for (const index of [0, 1]) {
      const key = tablePda(index);
      const table = w.get(key)!;
      const data = Buffer.from(table.data);
      data.writeBigUInt64LE(BigInt(22 + index), 8 + 32);
      w.svm.set(key, { ...table, data });
    }
    expect(w.info(carPda(21))).toBeNull();
    const { carNo, match } = await w.board(w.rider());
    expect(carNo).toBe(22n);
    expect(decodeConfig(w.info(configPda())!.data).boardingMatch.equals(match)).toBe(true);
    expect((await loadCar(w.reader(), match))!.car.seated).toBe(1);
  });

  it("the worked example: 5 riders at 1 Gema, Dee last off, 151 / 62 / 37 TXP from the TXP records, every entry burned", { timeout: 180_000 }, async () => {
    const w = await World.create();
    const car = await w.rideWith(5, crashesAfter(30_000));
    const [ana, ben, cy, dee] = w.riders;
    for (const [who, secs] of [[ana, 8], [cy, 27], [ben, 28], [dee, 29]] as [Person, number][]) {
      w.at(car.table, secs);
      w.jump(car.table, car.carNo, who);
    }
    w.impact(car.table, car.tableIndex);
    expect(decodeTable(w.get(car.table)!.data).outcome).toBe("placed");
    const done = await w.finish(car);
    expect(done.done).toBe(true);
    expect(done.sent).toContain("reveal");
    expect(done.sent).toContain("finalize");
    // 5 Gemas aboard: 250 TXP. Dee 151, Ben 62, Cy 37; Ana (early) and Eve (aboard) 0.
    expect(w.riders.map((p) => w.txp(p))).toEqual([0n, 62n, 37n, 151n, 0n]);
    expect(railcarTxp(5, 1n, 4)).toEqual([151n, 62n, 37n]);
    expect(railcarTxp(10, 1n, 4)).toEqual([300n, 125n, 75n]);
    for (const p of w.riders) expect(w.gemas(p)).toBe(START - ONE_GEMA);
    expect(w.info(car.match)).toBeNull();
    // the history reads the same places from the finish's own events
    const settled = done.finishTxs.flatMap((inner) => decodeMatchRecords(inner)).find((r) => r.type === "seats-start");
    expect(settled && "places" in settled ? settled.places.map((x) => [x.seat, x.txp]) : null).toEqual([[DEE, 151], [BEN, 62], [CY, 37]]);
    const sizes = [...w.sizes].map(([k, s]) => "  " + s.bytes + " B, " + s.accounts + " accounts: " + k).join("\n");
    console.log("Railcar transactions, 5 riders, no lookup table (largest of each kind):\n" + sizes);
  });

  it("one Jumper takes all 250 TXP, two split 70 / 30", { timeout: 180_000 }, async () => {
    const draw = crashesAfter(40_000);
    const one = await World.create();
    const c1 = await one.rideWith(5, draw);
    one.at(c1.table, 12);
    one.jump(c1.table, c1.carNo, one.riders[DEE]);
    one.impact(c1.table, c1.tableIndex);
    expect((await one.finish(c1)).done).toBe(true);
    expect(one.riders.map((p) => one.txp(p))).toEqual([0n, 0n, 0n, 250n, 0n]);
    const two = await World.create();
    const c2 = await two.rideWith(5, draw);
    two.at(c2.table, 30);
    two.jump(c2.table, c2.carNo, two.riders[CY]);
    two.at(c2.table, 31);
    two.jump(c2.table, c2.carNo, two.riders[BEN]);
    two.impact(c2.table, c2.tableIndex);
    expect((await two.finish(c2)).done).toBe(true);
    expect(two.riders.map((p) => two.txp(p))).toEqual([0n, 175n, 75n, 0n, 0n]);
  });

  it("nobody jumped: the ride ends by its signal, the refund pages pay every entry back, no TXP and no TXP record", { timeout: 180_000 }, async () => {
    const w = await World.create();
    const car = await w.rideWith(5, crashesBefore(40_000));
    w.impact(car.table, car.tableIndex);
    expect(decodeTable(w.get(car.table)!.data).outcome).toBe("refund");
    const done = await w.finish(car);
    expect(done.done).toBe(true);
    expect(done.sent).toContain("refund-page");
    expect(done.sent.at(-1)).toBe("close");
    for (const p of w.riders) {
      expect(w.gemas(p)).toBe(START);
      expect(w.txp(p)).toBe(0n);
      expect(w.get(txpRecordPda(1n, p.account))?.lamports ?? 0).toBe(0);
    }
    expect(w.info(car.match)).toBeNull();
  });

  it("a Player steps off before departure: the entry comes back, the seat is free for the next rider, and the car still leaves 30 s after its fifth", { timeout: 180_000 }, async () => {
    const w = await World.create();
    w.riders = Array.from({ length: 6 }, () => w.rider());
    let car = { carNo: 0n, match: PublicKey.default };
    for (const p of w.riders.slice(0, 4)) car = await w.board(p);
    const [ana] = w.riders;
    expect(w.gemas(ana)).toBe(START - ONE_GEMA);
    const loaded = (await loadCar(w.reader(), car.match))!;
    const seat = loaded.seats.find((s) => s.player.equals(ana.account))!;
    w.send([stepOffIx({ caller: ana.key, car: car.match, seat, markPayer: ana.key })], ana.kp);
    expect(w.gemas(ana)).toBe(START);
    // Ana boards again and the fifth and sixth join: four are still not five until the fifth rider boards
    car = await w.board(ana);
    car = await w.board(w.riders[4]);
    w.setTime(w.now + COUNTDOWN_SECS);
    w.send([checkDepartureIx(car.carNo, car.match)], w.relayer);
    const after = (await loadCar(w.reader(), car.match))!;
    expect(after.car.stage).toBe("departed");
    expect(after.seats.filter((s) => s.state === "seated")).toHaveLength(5);
  });
});
