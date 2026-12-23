import assert from "node:assert/strict";
import { describe, it } from "node:test";
import anchor, { type Idl } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import coreIdl from "../../app/src/lib/chain/idl/tesoro_core.json" with { type: "json" };
import { encodeWith } from "../../app/src/lib/chain/core/idl-fixture.ts";
import { accountPda, matchPda, protectionsPda } from "../../app/src/lib/chain/core/pdas.ts";
import * as ix from "./core-ix.ts";
import { CORE_ID, eventAuthority, receiptAddress } from "./kit.ts";

const { BN, BorshAccountsCoder } = anchor;
const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
const k = () => Keypair.generate().publicKey;
const has = (i: { keys: { pubkey: PublicKey }[] }, key: PublicKey) => i.keys.some((x) => x.pubkey.equals(key));
const writable = (i: { keys: { pubkey: PublicKey; isWritable: boolean }[] }, key: PublicKey) => i.keys.find((x) => x.pubkey.equals(key))?.isWritable;

const bytes = (key: PublicKey) => [...key.toBytes()];
const party = (player: PublicKey, limitFrom = 0) => ({ player: bytes(player), signer: bytes(player), limit_from: new BN(limitFrom) });
async function matchAccount(o: { opener: PublicKey; game: PublicKey; a: PublicKey; b?: PublicKey; stage?: "Open" | "Active" | "Closed"; limitFrom?: number; payer: PublicKey; publicIn?: number }) {
  return coder.encode("MatchState", {
    bump: 255,
    rules_version: 2,
    inner: {
      id: { opener: bytes(o.opener), n: new BN(4) },
      meta: { private: o.publicIn === undefined, asset: 0 },
      game: bytes(o.game),
      settle_authority: bytes(k()),
      deploy_slot: new BN(1),
      entry: new BN(5_000_000),
      opened_at: new BN(1_000),
      deadline: new BN(2_000),
      deadline_abs: new BN(3_000),
      a: party(o.a, o.limitFrom ?? 0),
      b: o.b ? party(o.b) : null,
      paired_at: new BN(o.b ? 1_100 : 0),
      tournament: new BN(o.publicIn ?? 0),
      stage: { [o.stage ?? "Open"]: {} },
      kind: null,
    },
    listing_epoch: 1,
    payer: o.payer, opponent: null,
  });
}

// Every builder must produce an instruction the IDL accepts: a renamed or added account fails here, not on the chain.
describe("core instruction builders", () => {
  it("close_match names the Match and the key that paid its rent", () => {
    const [caller, matchState, payer] = [k(), k(), k()];
    const i = ix.closeMatchIx({ caller, matchState, matchPayer: payer });
    assert.equal(i.programId.toBase58(), CORE_ID.toBase58());
    assert.deepEqual(i.keys.map((m) => m.pubkey.toBase58()), [caller, matchState, payer].map((x) => x.toBase58()));
    assert.equal(writable(i, payer), true);
  });
  it("close_receipt, close_pair and refresh_listing build", () => {
    const [caller, payer] = [k(), k()];
    assert.ok(has(ix.closeReceiptIx({ caller, receipt: k(), payer }), payer));
    assert.ok(has(ix.closePairIx({ caller, pair: k(), payer }), payer));
    assert.ok(has(ix.refreshListingIx({ gameRecord: k(), game: k() }), CORE_ID) === false);
  });
  it("refund_match of an unjoined Match credits the opener's Account and the opener's Entry Limit when one counted", async () => {
    const [opener, caller, game, ana] = [k(), k(), k(), k()];
    const matchState = matchPda(opener, 4n);
    const account = accountPda(ana);
    const config = await encodeWith("Config", {
      bump: 1, admin: k(), rules_version: 2, usdc_mint: k(), usdo_mint: k(), reserve: k(), rollover: k(), fee_account: k(), authority_bump: 255,
      settings: { purchase_fee_bps: 1_500, cashout_fee_bps: 500, prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: new BN(100_000_000), max_small: 4_096 }, max_payout_per_txp: new BN(19_000), tournament_secs: new BN(604_800), seal_grace_secs: new BN(3_600), review_secs: new BN(86_400), claim_secs: new BN(2_592_000) },
      kyc_authority: k(), latest_tournament: new BN(0),
    });
    const data = await matchAccount({ opener, game, a: account, limitFrom: 900, payer: caller });
    const conn = { getMultipleAccountsInfo: async () => [{ data, lamports: 1, owner: CORE_ID, executable: false }, { data: config, lamports: 1, owner: CORE_ID, executable: false }] } as never;
    const i = (await ix.refundMatchIx(conn, { caller, payer: caller, matchState }))!;
    assert.ok(has(i, eventAuthority) && has(i, receiptAddress(matchState)));
    assert.equal(writable(i, account), true, "the opener's Account is credited");
    assert.equal(writable(i, protectionsPda(account)), true, "a counted entry goes back to the Entry Limit");
  });
  it("refund_match of a joined public Match reads no Tournament: a refund credits no TXP", async () => {
    const [opener, caller, game, ana, ben] = [k(), k(), k(), k(), k()];
    const config = await encodeWith("Config", {
      bump: 1, admin: k(), rules_version: 2, usdc_mint: k(), usdo_mint: k(), reserve: k(), rollover: k(), fee_account: k(), authority_bump: 255,
      settings: { purchase_fee_bps: 1_500, cashout_fee_bps: 500, prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: new BN(100_000_000), max_small: 4_096 }, max_payout_per_txp: new BN(19_000), tournament_secs: new BN(604_800), seal_grace_secs: new BN(3_600), review_secs: new BN(86_400), claim_secs: new BN(2_592_000) },
      kyc_authority: k(), latest_tournament: new BN(1),
    });
    const data = await matchAccount({ opener, game, a: accountPda(ana), b: accountPda(ben), stage: "Active", payer: caller, publicIn: 1 });
    // Only the Match and Config exist: a refund that asked for its Tournaments would throw.
    const conn = { getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((_, n) => (n === 0 ? { data } : n === 1 ? { data: config } : null)) } as never;
    const i = (await ix.refundMatchIx(conn, { caller, payer: caller, matchState: matchPda(opener, 4n) }))!;
    assert.equal(writable(i, accountPda(ana)), true);
    assert.equal(writable(i, accountPda(ben)), true);
  });
  it("refund_match of a Match that is already closed is nothing to send", async () => {
    const [opener, game, a, payer] = [k(), k(), k(), k()];
    const data = await matchAccount({ opener, game, a, stage: "Closed", payer });
    const conn = { getMultipleAccountsInfo: async () => [{ data }, { data: Buffer.alloc(0) }] } as never;
    assert.equal(await ix.refundMatchIx(conn, { caller: payer, payer, matchState: k() }), null);
  });
});
