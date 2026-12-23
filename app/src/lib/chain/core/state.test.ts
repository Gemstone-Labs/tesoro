import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "../idl/tesoro_core.json";
import { encodeWith } from "./idl-fixture";
import { AWAY_BYTES } from "../away-plan";
import { accountPda, configPda, protectionsPda } from "./pdas";
import { configData } from "@/server/sponsor/fixtures";
import { decodeAccount, decodeConfig, decodeConfigAdmin, decodeMatch, decodeTournament, readCore, readWallet, txpOf } from "./state";

const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
const k = () => Keypair.generate().publicKey;

describe("core account decoders", () => {
  it("read a Player's Gemas and next Match", async () => {
    const data = await coder.encode("TesoroAccount", { bump: 1, authority: k(), gemas: new BN(15_000_000), next_match: new BN(3), open_matches: 1 });
    expect(decodeAccount(data)).toEqual({ gemas: 15_000_000n, nextMatch: 3n, openMatches: 1 });
  });

  it("read the fees, the Tournament length and the latest Tournament from Config", async () => {
    const [usdc, usdo, reserve, rollover, fee] = [k(), k(), k(), k(), k()];
    const data = await encodeWith("Config", {
      bump: 1,
      admin: k(),
      rules_version: 2,
      usdc_mint: usdc,
      usdo_mint: usdo,
      reserve,
      rollover,
      fee_account: fee,
      authority_bump: 255,
      settings: {
        purchase_fee_bps: 1_500,
        cashout_fee_bps: 500,
        prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: new BN(100_000_000), max_small: 4_096 },
        max_payout_per_txp: new BN(19_000),
        tournament_secs: new BN(604_800),
        seal_grace_secs: new BN(3_600),
        review_secs: new BN(86_400),
        claim_secs: new BN(2_592_000),
      },
      kyc_authority: k(),
      latest_tournament: new BN(7),
    });
    expect(decodeConfig(data)).toEqual({
      usdcMint: usdc,
      usdoMint: usdo,
      reserve,
      feeAccount: fee,
      purchaseFeeBps: 1_500,
      cashoutFeeBps: 500,
      tournamentSecs: 604_800,
      sealGraceSecs: 3_600,
      latestTournament: 7n,
    });
  });

  it("read what update_config takes from Config: admin, KYC key, fee account and settings", async () => {
    const [admin, kyc, fee] = [k(), k(), k()];
    const prize_rules = { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: new BN(25_000_000), max_small: 4_096 };
    const data = await encodeWith("Config", {
      bump: 1, admin, rules_version: 2, usdc_mint: k(), usdo_mint: k(), reserve: k(), rollover: k(), fee_account: fee, authority_bump: 255,
      settings: { purchase_fee_bps: 1_500, cashout_fee_bps: 500, prize_rules, max_payout_per_txp: new BN(19_000), tournament_secs: new BN(604_800), seal_grace_secs: new BN(3_600), review_secs: new BN(86_400), claim_secs: new BN(2_592_000) },
      kyc_authority: kyc,
      latest_tournament: new BN(7),
    });
    expect(decodeConfigAdmin(data)).toEqual({
      admin,
      kycAuthority: kyc,
      feeAccount: fee,
      settings: {
        purchase_fee_bps: 1_500,
        cashout_fee_bps: 500,
        prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: 25_000_000n, max_small: 4_096 },
        max_payout_per_txp: 19_000n,
        tournament_secs: 604_800n,
        seal_grace_secs: 3_600n,
        review_secs: 86_400n,
        claim_secs: 2_592_000n,
      },
    });
  });

  it("read a Tournament's window", async () => {
    const data = await encodeWith("Tournament", {
      bump: 1,
      rules_version: 2,
      n: new BN(7),
      start: new BN(1_799_395_200),
      end: new BN(1_800_000_000),
      rules: {
        prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: new BN(100_000_000), max_small: 4_096 },
        max_payout_per_txp: new BN(19_000),
        seal_grace_secs: new BN(3_600),
        review_secs: new BN(86_400),
        claim_secs: new BN(2_592_000),
      },
      stage: { Running: {} },
      pool_bump: 254,
      total_txp: new BN(0),
    });
    expect(decodeTournament(data)).toEqual({ n: 7n, start: 1_799_395_200, end: 1_800_000_000, sealGraceSecs: 3_600 });
  });

  it("read a joined public Match", async () => {
    const [opener, ana, ben, seatA, seatB, game, payer] = [k(), k(), k(), k(), k(), k(), k()];
    const data = await coder.encode("MatchState", {
      bump: 1,
      rules_version: 2,
      inner: {
        id: { opener: [...opener.toBytes()], n: new BN(4) },
        meta: { private: false, asset: 0 },
        game: [...game.toBytes()],
        settle_authority: [...k().toBytes()],
        deploy_slot: new BN(10),
        entry: new BN(5_000_000),
        opened_at: new BN(100),
        deadline: new BN(200),
        deadline_abs: new BN(300),
        a: { player: [...ana.toBytes()], signer: [...seatA.toBytes()], limit_from: new BN(0) },
        b: { player: [...ben.toBytes()], signer: [...seatB.toBytes()], limit_from: new BN(90) },
        paired_at: new BN(110),
        tournament: new BN(7),
        stage: { Active: {} },
        kind: null,
      },
      listing_epoch: 1,
      payer,
      opponent: ben,
    });
    const m = decodeMatch(data);
    expect(m.invited?.equals(ben)).toBe(true);
    expect(m.opened).toEqual({ slot: 10n, number: 1 });
    expect(m).toMatchObject({ n: 4n, private: false, entry: 5_000_000n, stage: "active", tournament: 7n, deadline: 200 });
    expect(m.opener.equals(opener) && m.game.equals(game) && m.payer.equals(payer)).toBe(true);
    expect(m.a.player.equals(ana) && m.a.limitFrom === 0n).toBe(true);
    expect(m.b?.player.equals(ben) && m.b.signer.equals(seatB) && m.b.limitFrom === 90n).toBe(true);
  });

  it("read a TXP record's TXP, and zero for a missing one", () => {
    const data = Buffer.alloc(8 + 1 + 8 + 32 + 8 + 8 + 2 + 32);
    data.writeBigUInt64LE(500n, 49);
    expect(txpOf({ data })).toBe(500n);
    expect(txpOf(null)).toBe(0n);
  });
});

describe("Wallet and public reads", () => {
  const owner = k();
  const conn = (byKey: Map<string, Buffer | null>) => ({
    getMultipleAccountsInfo: async (keys: { toBase58(): string }[]) => keys.map((key) => {
      const data = byKey.get(key.toBase58());
      return data ? ({ data, owner: k(), lamports: 1, executable: false } as never) : null;
    }),
  });

  it("readWallet reads the Player's Break and Self-Exclusion with the rest (buy_gemas refuses during either)", async () => {
    const away = Buffer.alloc(AWAY_BYTES);
    away.writeBigInt64LE(1_900_000_000n, AWAY_BYTES - 16);
    away.writeBigInt64LE(0n, AWAY_BYTES - 8);
    const w = await readWallet(conn(new Map([[configPda().toBase58(), null], [protectionsPda(accountPda(owner)).toBase58(), away]])) as never, owner);
    expect(w.away).toEqual({ breakUntil: 1_900_000_000, selfExclusionUntil: 0 });
  });

  it("readWallet: no Protections account means neither", async () => {
    const w = await readWallet(conn(new Map()) as never, owner);
    expect(w.away).toEqual({ breakUntil: 0, selfExclusionUntil: 0 });
  });

  it("readCore fails, never answers 'no Tournament', when Config names one the read missed", async () => {
    const data = await configData();
    await expect(readCore(conn(new Map([[configPda().toBase58(), data]])) as never)).rejects.toThrow(/Tournament 7/);
  });
});
