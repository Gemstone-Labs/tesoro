import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { blockers, enumerate, flagValues, inventory, type Kind, type Row } from "./inventory.ts";

const disc = (b: number) => Buffer.alloc(8, b);
const kinds: Kind[] = [
  { name: "MatchState", discriminator: disc(1), sizes: [358, 391] },
  { name: "GameRecord", discriminator: disc(2), sizes: [] },
];
/** One enumeration of accounts given as [discriminator byte, size]. */
const rows = (accounts: [number, number][]): Row[] => accounts.map(([d, size], i) => ({ address: `account-${i}`, head: disc(d), size }));

describe("the raw account inventory", () => {
  it("counts each kind by size without decoding, and what fits no kind", () => {
    const inv = inventory(kinds, rows([[1, 358], [1, 358], [1, 391], [1, 300], [2, 198], [9, 10]]));
    assert.deepEqual(inv.rows[0], { name: "MatchState", total: 4, bySize: [{ size: 358, count: 2 }, { size: 391, count: 1 }], otherSize: 1, oldGeneration: 0 });
    assert.deepEqual(inv.rows[1], { name: "GameRecord", total: 1, bySize: [], otherSize: 0, oldGeneration: 0 });
    assert.equal(inv.unknown, 1);
  });

  it("stops the upgrade while one Match of either size is left", () => {
    const left = inventory(kinds, rows([[1, 358], [2, 198]]));
    assert.deepEqual(blockers(left, ["MatchState"]), ["1 MatchState left: settle or refund and close each before the upgrade"]);
    const drained = inventory(kinds, rows([[2, 198]]));
    assert.deepEqual(blockers(drained, ["MatchState"]), []);
  });

  it("names an unexpected size and a kind the IDL does not have", () => {
    const inv = inventory(kinds, rows([[1, 300], [9, 10]]));
    assert.deepEqual(blockers(inv, ["Match"]), ["Match is not a kind of account in the IDL", "1 MatchState at a size other than 358 or 391"]);
  });

  it("takes type and size from the same row, so a kind's sizes always add up to its total", () => {
    const inv = inventory(kinds, rows([[1, 358], [1, 391], [1, 12]]));
    const m = inv.rows[0];
    assert.equal(m.bySize.reduce((n, s) => n + s.count, 0) + m.otherSize, m.total);
  });

  it("sets apart an account that is not at the address its own bytes give: no instruction of this program takes it", () => {
    // the kind's address is spelled in the bytes after the discriminator
    const placed: Kind = { ...kinds[0], addressOf: (head) => head.subarray(8).toString() };
    const at = (address: string, names: string, size: number): Row => ({ address, head: Buffer.concat([disc(1), Buffer.from(names)]), size });
    const inv = inventory([placed], [at("m1", "m1", 391), at("m2", "m2", 358), at("old1", "zz", 776), at("old2", "", 776)]);
    assert.deepEqual(inv.rows[0], { name: "MatchState", total: 2, bySize: [{ size: 358, count: 1 }, { size: 391, count: 1 }], otherSize: 0, oldGeneration: 2 });
    assert.deepEqual(blockers(inv, ["MatchState"]), ["2 MatchState left: settle or refund and close each before the upgrade"]);
    assert.deepEqual(blockers(inventory([placed], [at("old1", "zz", 776)]), ["MatchState"]), [], "what the previous core left behind stops nothing");
  });

  it("stops when the accounts of no known kind are not as many as were counted before", () => {
    const inv = inventory(kinds, rows([[2, 198], [9, 10], [9, 10]]));
    assert.deepEqual(blockers(inv, [], { unknown: 2 }), []);
    assert.deepEqual(blockers(inv, [], { unknown: 1 }), ["2 accounts with no known discriminator, not the 1 counted before"]);
    assert.deepEqual(blockers(inv, [], { unknown: 3 }), ["2 accounts with no known discriminator, not the 3 counted before"]);
  });

  it("refuses an enumeration that names an account twice", () => {
    const twice = [...rows([[1, 358]]), ...rows([[1, 391]])];
    assert.throws(() => inventory(kinds, twice), /account-0 is listed twice/);
  });
});

describe("enumerating a program's accounts in one request", () => {
  const PROGRAM = "Core1111111111111111111111111111111111111111";
  const account = (d: number, space: number | undefined, owner = PROGRAM) => ({ data: [disc(d).subarray(0, Math.min(8, space ?? 8)).toString("base64"), "base64"], owner, space });
  const rpc = (value: unknown[], calls: unknown[][] = []) => async (method: string, params: unknown[]) => {
    calls.push([method, ...params]);
    return { context: { slot: 4242 }, value };
  };

  it("asks once, for the first bytes of every account at finalized, and reports the slot that one answer was read at", async () => {
    const calls: unknown[][] = [];
    const got = await enumerate(rpc([{ pubkey: "A", account: account(1, 358) }, { pubkey: "B", account: account(2, 198) }], calls), PROGRAM, 8);
    assert.deepEqual(calls, [["getProgramAccounts", PROGRAM, { commitment: "finalized", encoding: "base64", dataSlice: { offset: 0, length: 8 }, withContext: true }]]);
    assert.equal(got.slot, 4242);
    assert.deepEqual(got.rows, [{ address: "A", head: disc(1), size: 358 }, { address: "B", head: disc(2), size: 198 }]);
  });

  it("stops when the RPC does not say an account's size: a count by type alone proves nothing about sizes", async () => {
    await assert.rejects(enumerate(rpc([{ pubkey: "A", account: account(1, undefined) }]), PROGRAM, 8), /A: the RPC gave no size/);
  });

  it("stops on a row another program owns, a row with no address, and an answer with no slot", async () => {
    await assert.rejects(enumerate(rpc([{ pubkey: "A", account: account(1, 358, "Other111") }]), PROGRAM, 8), /A is owned by Other111/);
    await assert.rejects(enumerate(rpc([{ account: account(1, 358) }]), PROGRAM, 8), /a row with no address/);
    await assert.rejects(enumerate(async () => ({ value: [] }), PROGRAM, 8), /no slot/);
    await assert.rejects(enumerate(async () => [], PROGRAM, 8), /no slot/);
  });

  it("stops when the bytes returned are not the account's first ones", async () => {
    const short = { pubkey: "A", account: { data: [Buffer.alloc(3).toString("base64"), "base64"], owner: PROGRAM, space: 358 } };
    await assert.rejects(enumerate(rpc([short]), PROGRAM, 8), /A: 3 bytes returned for a 358-byte account/);
  });
});

describe("the inventory's flags", () => {
  it("reads each value, and refuses a flag whose value is missing instead of treating it as absent", () => {
    assert.deepEqual(flagValues(["--rpc", "u", "--only-size", "A=1", "--only-size", "B=2"], "only-size"), ["A=1", "B=2"]);
    assert.deepEqual(flagValues(["--rpc", "u"], "expect-unknown"), []);
    assert.throws(() => flagValues(["--rpc", "u", "--expect-unknown"], "expect-unknown"), /--expect-unknown needs a value/);
    assert.throws(() => flagValues(["--expect-zero", "--rpc", "u"], "expect-zero"), /--expect-zero needs a value/);
    assert.throws(() => flagValues(["--only-size", ""], "only-size"), /--only-size needs a value/);
  });
});
