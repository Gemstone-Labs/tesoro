/**
 * tesoro_core's accounts as the app reads them: Config, a Player's Account, Tournaments, TXP records and Matches.
 * Every amount is a `bigint` in base units (1 Gema = 1 USDO = 1 USDC = 1,000,000).
 */
import { BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { PublicKey, type AccountInfo, type Connection } from "@solana/web3.js";
import coreIdl from "../idl/tesoro_core.json";
import { AWAY_BYTES, NOT_AWAY, decodeAway, type AwayData } from "../away-plan";
import { accountPda, configPda, poolPda, protectionsPda, tournamentPda, txpRecordPda } from "./pdas";
import { ataOf, tokenAmount } from "./token";
import type { TournamentWindow } from "./tournament";

const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
type Raw = Record<string, any>;
const big = (v: { toString(): string }) => BigInt(v.toString());
const key = (v: PublicKey | number[] | Uint8Array) => (v instanceof PublicKey ? v : new PublicKey(Uint8Array.from(v)));

export interface CoreConfig {
  usdcMint: PublicKey;
  usdoMint: PublicKey;
  reserve: PublicKey;
  feeAccount: PublicKey;
  purchaseFeeBps: number;
  cashoutFeeBps: number;
  tournamentSecs: number;
  sealGraceSecs: number;
  /** The highest Tournament opened; 0 before the first. */
  latestTournament: bigint;
}

export function decodeConfig(data: Uint8Array): CoreConfig {
  const c: Raw = coder.decode("Config", Buffer.from(data));
  const s = c.settings;
  return {
    usdcMint: c.usdc_mint,
    usdoMint: c.usdo_mint,
    reserve: c.reserve,
    feeAccount: c.fee_account,
    purchaseFeeBps: s.purchase_fee_bps,
    cashoutFeeBps: s.cashout_fee_bps,
    tournamentSecs: Number(s.tournament_secs),
    sealGraceSecs: Number(s.seal_grace_secs),
    latestTournament: big(c.latest_tournament),
  };
}

export interface PlayerAccount {
  gemas: bigint;
  /** The `n` of the next Match this Account opens. */
  nextMatch: bigint;
  openMatches: number;
}

export function decodeAccount(data: Uint8Array): PlayerAccount {
  const a: Raw = coder.decode("TesoroAccount", Buffer.from(data));
  return { gemas: big(a.gemas), nextMatch: big(a.next_match), openMatches: a.open_matches };
}

export interface TournamentView extends TournamentWindow {
  /** Unix seconds. */
  start: number;
}

export function decodeTournament(data: Uint8Array): TournamentView {
  const t: Raw = coder.decode("Tournament", Buffer.from(data));
  return { n: big(t.n), start: Number(t.start), end: Number(t.end), sealGraceSecs: Number(t.rules.seal_grace_secs) };
}

/** TXP of a TXP record (`["v2", "txp", n, account]`): discriminator 8, bump 1, n 8, account 32, then txp u64. It is not in the IDL. */
export const txpOf = (info: Pick<AccountInfo<Uint8Array>, "data"> | null | undefined): bigint =>
  info && info.data.length >= 57 ? new DataView(info.data.buffer, info.data.byteOffset, info.data.byteLength).getBigUint64(49, true) : 0n;

export type MatchStage = "open" | "active" | "closed";

export interface CoreMatch {
  opener: PublicKey;
  n: bigint;
  game: PublicKey;
  private: boolean;
  asset: number;
  /** Each side's entry, in base units. */
  entry: bigint;
  stage: MatchStage;
  openedAt: number;
  deadline: number;
  a: { player: PublicKey; signer: PublicKey; limitFrom: bigint };
  b: { player: PublicKey; signer: PublicKey; limitFrom: bigint } | null;
  /** The Tournament stored at pairing; 0 while Open. */
  tournament: bigint;
  /** Who paid the account's rent (gets it back at `close_match`). */
  payer: PublicKey;
}

const party = (p: Raw) => ({ player: key(p.player), signer: key(p.signer), limitFrom: big(p.limit_from) });

export function decodeMatch(data: Uint8Array): CoreMatch {
  const m: Raw = coder.decode("MatchState", Buffer.from(data));
  const r = m.inner;
  return {
    opener: key(r.id.opener),
    n: big(r.id.n),
    game: key(r.game),
    private: r.meta.private,
    asset: r.meta.asset,
    entry: big(r.entry),
    stage: (Object.keys(r.stage)[0] ?? "open").toLowerCase() as MatchStage,
    openedAt: Number(r.opened_at),
    deadline: Number(r.deadline),
    a: party(r.a),
    b: r.b ? party(r.b) : null,
    tournament: big(r.tournament),
    payer: m.payer,
  };
}

/** What the Wallet shows and what a purchase, cash-out or public settle needs to know. */
export interface WalletState {
  config: CoreConfig | null;
  /** The latest Tournament opened, and the USDO in its Pool. */
  tournament: (TournamentView & { pool: bigint }) | null;
  /** The Player's Account, `null` before it exists. */
  account: PlayerAccount | null;
  /** This Tournament's TXP of the Player. */
  txp: bigint;
  usdo: bigint;
  usdc: bigint;
  /** The Player's Break and Self-Exclusion end times (zero: none); `buy_gemas` refuses while either runs. */
  away: AwayData;
}

type Reader = Pick<Connection, "getMultipleAccountsInfo">;

/** Config and the latest Tournament (with its Pool): what every purchase and public settle reads first. */
export async function readCore(conn: Reader): Promise<{ config: CoreConfig | null; tournament: WalletState["tournament"] }> {
  const [c] = await conn.getMultipleAccountsInfo([configPda()], "confirmed");
  if (!c) return { config: null, tournament: null };
  const config = decodeConfig(c.data);
  if (config.latestTournament === 0n) return { config, tournament: null };
  const [t, pool] = await conn.getMultipleAccountsInfo([tournamentPda(config.latestTournament), poolPda(config.latestTournament)], "confirmed");
  // A lagging RPC can know the Config before the Tournament it names: that is a failed read, never "no Tournament yet".
  if (!t) throw new Error(`Tournament ${config.latestTournament} is missing from the read.`);
  return { config, tournament: { ...decodeTournament(t.data), pool: tokenAmount(pool) } };
}

export async function readWallet(conn: Reader, wallet: PublicKey): Promise<WalletState> {
  const account = accountPda(wallet);
  const [c, a, p] = await conn.getMultipleAccountsInfo([configPda(), account, protectionsPda(account)], "confirmed");
  const config = c ? decodeConfig(c.data) : null;
  const n = config?.latestTournament ?? 0n;
  const away = p && p.data.length >= AWAY_BYTES ? decodeAway(p.data) : NOT_AWAY;
  if (!config) return { config, tournament: null, account: a ? decodeAccount(a.data) : null, txp: 0n, usdo: 0n, usdc: 0n, away };
  const [t, pool, usdo, usdc, rec] = await conn.getMultipleAccountsInfo(
    [tournamentPda(n), poolPda(n), ataOf(wallet, config.usdoMint), ataOf(wallet, config.usdcMint), txpRecordPda(n, account)],
    "confirmed",
  );
  return {
    config,
    tournament: n > 0n && t ? { ...decodeTournament(t.data), pool: tokenAmount(pool) } : null,
    account: a ? decodeAccount(a.data) : null,
    txp: n > 0n ? txpOf(rec) : 0n,
    usdo: tokenAmount(usdo),
    usdc: tokenAmount(usdc),
    away,
  };
}
