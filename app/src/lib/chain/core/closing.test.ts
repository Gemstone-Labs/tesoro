import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "../idl/tesoro_core.json";
import { closingAccounts } from "./closing";
import { encodeWith } from "./idl-fixture";
import { accountPda, configPda, matchPda, tournamentPda } from "./pdas";

const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
const k = () => Keypair.generate().publicKey;
const WEEK = 604_800;
const GRACE = 3_600;
const T1_END = 1_800_000_000;

const rules = { prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: new BN(100_000_000), max_small: 4_096 }, max_payout_per_txp: new BN(19_000) };
const config = (latest: number) =>
  encodeWith("Config", {
    bump: 1, admin: k(), rules_version: 2, usdc_mint: k(), usdo_mint: k(), reserve: k(), rollover: k(), fee_account: k(), authority_bump: 255,
    settings: { purchase_fee_bps: 1_500, cashout_fee_bps: 500, ...rules, tournament_secs: new BN(WEEK), seal_grace_secs: new BN(GRACE), review_secs: new BN(86_400), claim_secs: new BN(2_592_000) },
    kyc_authority: k(), latest_tournament: new BN(latest),
  });
const tournament = (n: number, end: number) =>
  encodeWith("Tournament", {
    bump: 1, rules_version: 2, n: new BN(n), start: new BN(end - WEEK), end: new BN(end),
    rules: { ...rules, seal_grace_secs: new BN(GRACE), review_secs: new BN(86_400), claim_secs: new BN(2_592_000) },
    stage: { Running: {} }, pool_bump: 254, total_txp: new BN(0),
  });

/** Ana opened a public $5 Match that Ben joined during Tournament 1. */
async function chain() {
  const [ana, ben] = [accountPda(k()), accountPda(k())];
  const side = (p: PublicKey) => ({ player: [...p.toBytes()], signer: [...k().toBytes()], limit_from: new BN(0) });
  const match = matchPda(ana, 4n);
  const accounts = new Map<string, Buffer>([
    [match.toBase58(), await coder.encode("MatchState", {
      bump: 1, rules_version: 2,
      inner: { id: { opener: [...ana.toBytes()], n: new BN(4) }, meta: { private: false, asset: 0 }, game: [...k().toBytes()], settle_authority: [...k().toBytes()], deploy_slot: new BN(1), entry: new BN(5_000_000), opened_at: new BN(T1_END - 100), deadline: new BN(T1_END + 10_000), deadline_abs: new BN(T1_END + 20_000), a: side(ana), b: side(ben), paired_at: new BN(T1_END - 90), tournament: new BN(1), stage: { Active: {} }, kind: null },
      listing_epoch: 1, payer: k(), opponent: null,
    })],
    [configPda().toBase58(), await config(1)],
    [tournamentPda(1n).toBase58(), await tournament(1, T1_END)],
  ]);
  const conn = { getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((key) => (accounts.has(key.toBase58()) ? { data: accounts.get(key.toBase58())! } : null)) };
  return { conn: conn as never, match, ana, ben };
}

describe("closingAccounts", () => {
  it("a settle after Tournament 1's seal grace opens Tournament 2 first and credits it", async () => {
    const { conn, match } = await chain();
    const c = (await closingAccounts(conn, match, k(), T1_END + GRACE + 10))!;
    expect(c.prefix).toHaveLength(1);
    expect(c.remaining.some((a) => a.pubkey.equals(tournamentPda(2n)))).toBe(true);
  });

  it("a settle sent in the last two minutes of the seal grace opens Tournament 2 already, in case it lands after the grace", async () => {
    const { conn, match } = await chain();
    const c = (await closingAccounts(conn, match, k(), T1_END + GRACE - 60))!;
    expect(c.prefix).toHaveLength(1);
    const remaining = c.remaining.map((a) => a.pubkey.toBase58());
    expect(remaining).toContain(tournamentPda(1n).toBase58());
    expect(remaining).toContain(tournamentPda(2n).toBase58());
  });

  it("a settle well inside the seal grace opens nothing", async () => {
    const { conn, match } = await chain();
    const c = (await closingAccounts(conn, match, k(), T1_END + GRACE - 600))!;
    expect(c.prefix).toEqual([]);
  });

  it("a refund credits no TXP: no Tournament opened, only the Accounts passed", async () => {
    const { conn, match, ana, ben } = await chain();
    const c = (await closingAccounts(conn, match, k(), T1_END + GRACE + 10, { refund: true }))!;
    expect(c.prefix).toEqual([]);
    expect(c.remaining.map((a) => a.pubkey.toBase58())).toEqual([ana.toBase58(), ben.toBase58()]);
  });
});
