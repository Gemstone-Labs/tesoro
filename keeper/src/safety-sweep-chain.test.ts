import { matchPda } from "../../app/src/lib/chain/core/pdas.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { loadIdl } from "./runtime.ts";
import { Raced } from "./act.ts";
import { dbMatches, markGone, readHeadsByAddress, untabledOrRaced, waitingOf } from "./safety-sweep-chain.ts";
import { SLICE_LEN } from "./safety-sweep.ts";

const coder = new anchor.BorshAccountsCoder(loadIdl("tesoro_core"));
const { BN } = anchor;
const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const bytes = (k: PublicKey) => Array.from(k.toBytes());
const party = (n: number) => ({ player: bytes(key(n)), signer: bytes(key(n + 1)), limit_from: new BN(0) });
const fixture = Buffer.from(
  await coder.encode("MatchState", {
    bump: 254,
    rules_version: 2,
    inner: { id: { opener: bytes(key(3)), n: new BN(9) }, meta: { private: false, asset: 1 }, game: bytes(key(7)), settle_authority: bytes(key(8)), deploy_slot: new BN(5), entry: new BN(5_000_000), opened_at: new BN(1_700_000_100), deadline: new BN(1_700_086_500), deadline_abs: new BN(1_700_172_900), a: party(20), b: null, paired_at: new BN(0), tournament: new BN(0), stage: { Open: {} }, kind: null },
    listing_epoch: 1,
    payer: key(40),
  }),
);

describe("reading Match heads by address", () => {
  it("batches 100 addresses a call, slices the data, and calls a missing or non-Match account gone", async () => {
    const addresses = Array.from({ length: 205 }, (_, i) => new PublicKey(Buffer.concat([Buffer.alloc(31), Buffer.from([i + 1])])));
    addresses[0] = matchPda(key(3), 9n);
    const calls: { n: number; config: { dataSlice: unknown } }[] = [];
    const rpc = {
      call: async (method: string, args: unknown[]) => {
        const params = args as [string[], { dataSlice: unknown }];
        assert.equal(method, "getMultipleAccounts");
        calls.push({ n: params[0].length, config: params[1] });
        return { value: params[0].map((k: string) => (k === addresses[0].toBase58() ? { data: [fixture.subarray(0, SLICE_LEN).toString("base64"), "base64"] } : k === addresses[1].toBase58() ? { data: [Buffer.alloc(SLICE_LEN, 1).toString("base64"), "base64"] } : null)) };
      },
    };
    const { heads, gone } = await readHeadsByAddress(rpc, addresses);
    assert.deepEqual(calls.map((c) => c.n), [100, 100, 5]);
    assert.deepEqual(calls[0].config.dataSlice, { offset: 0, length: SLICE_LEN });
    assert.deepEqual(heads.map((h) => h.address.toBase58()), [addresses[0].toBase58()]);
    assert.equal(gone.length, 204);
  });
});

describe("the database side", () => {
  it("lists candidates and reports gone accounts through the two functions of migration 0024", async () => {
    const seen: [string, unknown][] = [];
    const db = async (fn: string, args: Record<string, unknown>) => {
      seen.push([fn, args]);
      return fn === "open_match_sweep_candidates" ? [key(1).toBase58()] : null;
    };
    assert.deepEqual((await dbMatches(db)).map((k) => k.toBase58()), [key(1).toBase58()]);
    await markGone(db, [key(2)]);
    await markGone(db, []);
    assert.deepEqual(seen, [["open_match_sweep_candidates", {}], ["open_match_account_gone", { p_match_states: [key(2).toBase58()] }]]);
  });

  it("refuses a reply that is not a list, so the sweep falls back to the chain", async () => {
    await assert.rejects(dbMatches(async () => null));
  });
});

describe("why an Active Match with no result waits", () => {
  const T = 1_800_000_000;
  it("is untabled once its Game's table wait after the join is over, with no Assignment (ticket 58)", () => {
    // Joined at T: the deadline is the join plus an hour.
    assert.equal(waitingOf(null, T + 3600, T + 299), null);
    assert.equal(waitingOf(null, T + 3600, T + 300), "untabled");
  });
  it("is unbegun once its Assignment's start window closed (ticket 59)", () => {
    assert.equal(waitingOf({ startDeadline: T + 60 }, T + 86_400, T + 60), null);
    assert.equal(waitingOf({ startDeadline: T + 60 }, T + 86_400, T + 61), "unbegun");
  });
});

describe("the sweep's refund_untabled", () => {
  const signer = { publicKey: key(5) };
  it("sends it with the keeper's key", async () => {
    const sent: unknown[] = [];
    const chain = { refundUntabled: async (...a: unknown[]) => (sent.push(a), "sig") };
    assert.equal(await untabledOrRaced(chain, signer, key(1), async () => true), "sig");
    assert.deepEqual(sent, [[signer, key(1)]]);
  });
  it("calls a refusal for a Match that is no longer Active a lost race", async () => {
    const chain = { refundUntabled: async () => Promise.reject(new Error("NotUntabled")) };
    await assert.rejects(untabledOrRaced(chain, signer, key(1), async () => false), Raced);
    await assert.rejects(untabledOrRaced(chain, signer, key(1), async () => true), /NotUntabled/);
  });
});
