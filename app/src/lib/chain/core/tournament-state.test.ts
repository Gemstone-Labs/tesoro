import { BN } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { encodeWith } from "./idl-fixture";
import { ORAO_FULFILLED_LEN, ORAO_NETWORK_STATE, ORAO_PROGRAM_ID, oraoAnswer, oraoFulfilledData, oraoNetworkStateData, oraoRequestAddress, oraoTreasury } from "./orao";
import { poolPda, rolloverPda, shardPda, tournamentPda, txpRecordPda } from "./pdas";
import { TOKEN_PROGRAM_ID } from "./token";
import { askMagicblockIx, claimBigIxs, finishSealIx, kycClaimPda, paySmallIxs, requestDrawIx, sealIx } from "./tournament-ix";
import { bigClaimable, claimUntil, decodeTournamentState, decodeTxpRecord, decodeTxpShard, isTxpRecord, reviewUntil, sealFrom, smallIsDone } from "./tournament-state";

const k = () => Keypair.generate().publicKey;

describe("the Tournament's draw state", () => {
  it("reads the rules snapshot, stage, plan, latest request and prize flags", async () => {
    const [winner, payer, request] = [k(), k(), k()];
    const smallDone = Array.from({ length: 512 }, () => 0);
    smallDone[0] = 0b1000_0001;
    const data = await encodeWith("Tournament", {
      n: new BN(7),
      start: new BN(1_000),
      end: new BN(2_000),
      rules: { prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: new BN(100_000_000), max_small: 4_096 }, max_payout_per_txp: new BN(19_000), seal_grace_secs: new BN(3_600), review_secs: new BN(86_400), claim_secs: new BN(604_800) },
      stage: { Drawn: {} },
      total_txp: new BN(10_000_000),
      payer,
      sealed_at: new BN(9_000),
      frozen: new BN(170_000_000_000),
      plan: { grand: new BN(42_500_000_000), big_each: new BN(4_250_000_000), big_count: 10, small_prize: new BN(100_000_000), small_count: 850, remainder: new BN(0) },
      backup_vrf: { Orao: {} },
      draw_from: new BN(100_000),
      req_asked: { Orao: {} },
      req_window: new BN(24),
      req_end: new BN(104_200),
      req_pending: false,
      orao_seed: Array.from({ length: 32 }, () => 5),
      orao_request: request,
      randomness: Array.from({ length: 32 }, () => 9),
      drawn_at: new BN(104_000),
      big_resolved: 2,
      big_winners: [winner, ...Array.from({ length: 10 }, () => PublicKey.default)],
      big_to_rollover: [0b10],
      big_paid: [0],
      small_done: smallDone,
      records_digest: Array(32).fill(7),
    });
    const t = decodeTournamentState(tournamentPda(7n), data);
    expect(t).toMatchObject({ n: 7n, stage: "drawn", totalTxp: 10_000_000n, frozen: 170_000_000_000n, backup: true, drawFrom: 100_000, bigResolved: 2, bigToRollover: 2, bigPaid: 0 });
    expect(t.recordsDigest).toEqual(new Uint8Array(32).fill(7));
    expect(t.rules).toEqual({ prize: { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100_000_000n, maxSmall: 4_096 }, maxPayoutPerTxp: 19_000n, sealGraceSecs: 3_600, reviewSecs: 86_400, claimSecs: 604_800 });
    expect(t.plan).toEqual({ grand: 42_500_000_000n, bigEach: 4_250_000_000n, bigCount: 10, smallPrize: 100_000_000n, smallCount: 850, remainder: 0n });
    expect(t.req).toMatchObject({ asked: "orao", window: 24n, end: 104_200, pending: false });
    expect(t.req.oraoRequest.equals(request)).toBe(true);
    expect(t.bigWinners[0]?.equals(winner)).toBe(true);
    expect(t.bigWinners[1]).toBeNull();
    expect(t.payer.equals(payer)).toBe(true);
    expect([sealFrom(t), reviewUntil(t), claimUntil(t)]).toEqual([5_600, 95_400, 708_800]);
    expect([bigClaimable(t, 0), bigClaimable(t, 1), bigClaimable(t, 2)]).toEqual([true, false, false]);
    expect([0, 1, 6, 7, 8].map((i) => smallIsDone(t, i))).toEqual([true, false, false, true, false]);
  });

  it("reads TXP records and shards, and tells a record by its discriminator", async () => {
    const [account, payer] = [k(), k()];
    const data = await encodeWith("TxpRecord", { n: new BN(7), account, txp: new BN(500), sealed_start: new BN(1_200), sealed: true, excluded: false, payer });
    const r = decodeTxpRecord(txpRecordPda(7n, account), data);
    expect(r).toMatchObject({ n: 7n, txp: 500n, sealedStart: 1_200n, sealed: true, excluded: false });
    expect(r.account.equals(account) && r.payer.equals(payer)).toBe(true);
    expect(isTxpRecord(data)).toBe(true);
    const shard = await encodeWith("TxpShard", { n: new BN(7), index: 3, records: new BN(4), total_txp: new BN(2_000), sealed: new BN(1), payer });
    expect(decodeTxpShard(shardPda(7n, 3), shard)).toMatchObject({ n: 7n, index: 3, records: 4n, totalTxp: 2_000n, sealed: 1n });
    expect(isTxpRecord(shard)).toBe(false);
  });
});

describe("ORAO's accounts", () => {
  const seed = new Uint8Array(32).fill(4);
  const answer = new Uint8Array(64).fill(6);
  const info = (data: Uint8Array, owner = ORAO_PROGRAM_ID) => ({ owner, data });

  it("reads a fulfilled answer for the stored seed only", () => {
    const data = oraoFulfilledData(seed, answer);
    expect(data.length).toBe(137);
    expect(oraoAnswer(info(data), seed)).toEqual(answer);
    expect(oraoAnswer(info(data), new Uint8Array(32).fill(1))).toBeNull();
    expect(oraoAnswer(info(data, k()), seed)).toBeNull();
    const pending = Uint8Array.from(data);
    pending[8] = 0;
    expect(oraoAnswer(info(pending), seed)).toBeNull();
    expect(oraoAnswer(info(Uint8Array.from([...data, 0])), seed)).toBeNull();
    expect(oraoAnswer(null, seed)).toBeNull();
    expect(ORAO_FULFILLED_LEN).toBe(137);
  });

  it("reads the treasury from the network state", () => {
    const treasury = k();
    expect(oraoTreasury(info(oraoNetworkStateData(treasury)))?.equals(treasury)).toBe(true);
    expect(oraoTreasury(info(oraoNetworkStateData(treasury), k()))).toBeNull();
  });

  it("derives the request address from the seed", () => {
    expect(oraoRequestAddress(seed).equals(PublicKey.findProgramAddressSync([Buffer.from("orao-vrf-randomness-request"), Buffer.from(seed)], ORAO_PROGRAM_ID)[0])).toBe(true);
  });
});

describe("the draw's instructions", () => {
  it("seal names each record and each of their shards once", () => {
    const accounts = [k(), k(), k()];
    const records = accounts.map((account) => ({ address: txpRecordPda(7n, account), account }));
    const ix = sealIx(7n, records, () => 4);
    expect(ix.keys.slice(1).map((m) => m.pubkey.toBase58())).toEqual([...records.map((r) => r.address.toBase58()), shardPda(7n, 4).toBase58()]);
    expect(ix.keys.slice(1).every((m) => m.isWritable)).toBe(true);
  });

  it("finish_seal names the 16 shards in order", () => {
    expect(finishSealIx(7n).keys.slice(1).map((m) => m.pubkey.toBase58())).toEqual(Array.from({ length: 16 }, (_, i) => shardPda(7n, i).toBase58()));
  });

  it("request_draw names the previous Tournament except for the first", () => {
    expect(requestDrawIx(1n).keys[2].pubkey.toBase58()).not.toBe(tournamentPda(0n).toBase58());
    expect(requestDrawIx(2n).keys[2].pubkey.equals(tournamentPda(1n))).toBe(true);
    expect(requestDrawIx(2n).keys[3].pubkey.equals(poolPda(2n))).toBe(true);
    expect(requestDrawIx(2n).keys[4].pubkey.equals(rolloverPda())).toBe(true);
  });

  it("ask_magicblock leaves the ORAO candidate out unless one is pending", () => {
    const payer = k();
    const without = askMagicblockIx(7n, payer, 1_000_000n, null);
    const candidate = k();
    const withIt = askMagicblockIx(7n, payer, 1_000_000n, candidate);
    expect(without.keys[3].isWritable || without.keys[3].isSigner).toBe(false);
    expect(withIt.keys[3].pubkey.equals(candidate)).toBe(true);
    expect(withIt.keys.find((m) => m.pubkey.equals(ORAO_NETWORK_STATE))).toBeUndefined();
  });

  it("pay_small creates the wallet's USDO account first, and skips it for an excluded record", () => {
    const o = { n: 7n, prize: 311, record: k(), account: k(), wallet: k(), usdoMint: k(), payer: k() };
    expect(paySmallIxs({ ...o, excluded: false }).map((i) => i.programId.toBase58())).toHaveLength(2);
    expect(paySmallIxs({ ...o, excluded: true })).toHaveLength(1);
  });

  it("claim_big is signed by the payer, the wallet and the KYC key, and creates the nullifier record", () => {
    const a = { n: 7n, prize: 0, wallet: k(), kyc: k(), payer: k(), nullifier: new Uint8Array(32).fill(3), expiry: 2_000, usdoMint: k() };
    const [ata, claim] = claimBigIxs(a);
    expect(ata.programId.toBase58()).toBe("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    expect(claim.keys.filter((m) => m.isSigner).map((m) => m.pubkey.toBase58())).toEqual([a.payer, a.wallet, a.kyc].map((x) => x.toBase58()));
    expect(claim.keys.some((m) => m.pubkey.equals(kycClaimPda(7n, a.nullifier)) && m.isWritable)).toBe(true);
    expect(claim.keys.some((m) => m.pubkey.equals(TOKEN_PROGRAM_ID))).toBe(true);
  });
});
