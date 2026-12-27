import { CORE_ID, matchPda } from "../../app/src/lib/chain/core/pdas.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { RAILCAR_PROGRAM_ID } from "../../app/src/games/railcar/chain.ts";
import { GAME_IDS } from "../../app/src/lib/chain/games.ts";
import { GAME_LISTING_SLICE, PROGRAM_DATA_SLICE } from "../../app/src/lib/chain/game-listing.ts";
import { gameRecordOf, programDataOf } from "./kit.ts";
import { loadIdl } from "./runtime.ts";
import { Budget, Raced } from "./act.ts";
import { carFieldAt, carLen, decodeCar } from "../../app/src/lib/chain/many-seat.ts";
import { carProgressKey, checkListings, closeFinished, dbMatches, markGone, readHeadsByAddress, untabledOrRaced, waitingOf } from "./safety-sweep-chain.ts";
import { Deferred, FULL_SCAN_SECS, SLICE_LEN, headOf, memorySweepStore, safetySweep, sweepOutcome, type SweepDeps } from "./safety-sweep.ts";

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
    payer: key(40), opponent: null,
  }),
);

describe("reading Match heads by address", () => {
  it("batches 100 addresses a call, slices the data, and reports only explicit nulls as gone", async () => {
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
    assert.deepEqual(gone, addresses.slice(2));
  });
});

describe("the database side", () => {
  for (const mode of ["db", "full"] as const) {
    it(`${mode} sweep ignores a present legacy Match and reports only the absent account`, async () => {
      const n = Buffer.alloc(8);
      n.writeBigUInt64LE(9n);
      const [legacy] = PublicKey.findProgramAddressSync([Buffer.from("match"), key(3).toBuffer(), n], CORE_ID);
      const current = matchPda(key(3), 9n);
      const missing = matchPda(key(3), 10n);
      const gone: PublicKey[] = [];
      const rpc = {
        call: async (_method: string, [keys]: unknown[]) => ({
          value: (keys as string[]).map(k => k === missing.toBase58() ? null : { data: [fixture.toString("base64"), "base64"] }),
        }),
      };
      const unexpected = async (): Promise<never> => assert.fail("the only eligible Match is still open");
      const deps: SweepDeps = {
        dbMatches: async () => [legacy, current, missing],
        readHeads: addresses => readHeadsByAddress(rpc, addresses),
        scan: async () => [legacy, current].flatMap(address => headOf(address, fixture) ?? []),
        markGone: async addresses => { gone.push(...addresses); },
        committed: unexpected, progress: unexpected, finalize: unexpected, finish: unexpected, refund: unexpected,
      };
      const now = 1_700_000_200;
      const store = memorySweepStore({ seen: {}, fullScanAt: now - (mode === "full" ? FULL_SCAN_SECS : 60) });
      const report = await safetySweep(deps, store, { now });
      assert.equal(report.mode, mode);
      assert.deepEqual(report.scanned, { open: 1 });
      assert.deepEqual(report.candidates, []);
      assert.deepEqual(gone, [missing]);
    });
  }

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

describe("closing a settled Match", () => {
  it("waits for the hourly cap without counting as a failed try", async () => {
    const closed = Buffer.from(
      await coder.encode("MatchState", { ...coder.decode("MatchState", fixture), inner: { ...coder.decode("MatchState", fixture).inner, stage: { Closed: {} } } }),
    );
    let sent = 0;
    const ctx = (spent: number) => ({
      settings: { dryRun: false },
      payer: Keypair.generate(),
      budget: new Budget(100_000, { log: { append() {}, since: (at: number) => ({ lines: [{ at, sig: "refunds", lamports: spent }], damaged: 0 }) } }),
      conn: { getAccountInfo: async () => ({ data: closed }), getLatestBlockhash: async () => (sent++, Promise.reject(new Error("offline"))) },
    }) as never;
    await assert.rejects(closeFinished(ctx(100_000), key(1), String), Deferred);
    assert.equal(sent, 0);
    await assert.rejects(closeFinished(ctx(0), key(1), String), (e: Error) => !(e instanceof Deferred));
    assert.ok(sent > 0, "under the cap it is sent");
  });
});

describe("Game listings", () => {
  const now = Date.parse("2026-12-20T12:00:00Z") / 1000;
  const fortnight = 14 * 86400;
  const games = { ...GAME_IDS, railcar: RAILCAR_PROGRAM_ID };
  const ids = Object.values(games);

  function world(overrides: Partial<Record<keyof typeof games, { until?: number; deployed?: number; missing?: boolean }>> = {}) {
    const accounts = new Map<string, Buffer>();
    for (const [name, game] of Object.entries(games)) {
      const { until = now + fortnight + 1, deployed = 50, missing } = overrides[name as keyof typeof games] ?? {};
      const record = Buffer.alloc(GAME_LISTING_SLICE.length);
      record.writeBigInt64LE(BigInt(until));
      record.writeBigUInt64LE(50n, 8);
      if (!missing) accounts.set(gameRecordOf(game).toBase58(), record);
      const slot = Buffer.alloc(PROGRAM_DATA_SLICE.length);
      slot.writeBigUInt64LE(BigInt(deployed));
      accounts.set(programDataOf(game).toBase58(), slot);
    }
    const calls: unknown[] = [];
    const read = (keys: PublicKey[]) => keys.map(key => {
      const data = accounts.get(key.toBase58());
      return data ? { data } : null;
    });
    const conn = {
      async getMultipleAccountsInfoAndContext(keys: PublicKey[], config: { dataSlice: unknown }) {
        calls.push([keys, config.dataSlice]);
        return { context: { slot: 90 }, value: read(keys) };
      },
      async getMultipleAccountsInfo(keys: PublicKey[], config: { dataSlice: unknown; minContextSlot?: number }) {
        calls.push([keys, config.dataSlice, config.minContextSlot]);
        return read(keys);
      },
    };
    return { conn, calls, accounts };
  }

  function sweep(conn: Parameters<typeof checkListings>[0]) {
    const unexpected = async (): Promise<never> => assert.fail("no Matches to sweep");
    const deps: SweepDeps = {
      dbMatches: async () => [], readHeads: async () => ({ heads: [], gone: [] }),
      scan: unexpected, committed: unexpected, progress: unexpected, finalize: unexpected, finish: unexpected, refund: unexpected,
      listings: time => checkListings(conn, time),
    };
    const store = memorySweepStore({ seen: {}, fullScanAt: now - 60 });
    return safetySweep(deps, store, { now });
  }

  it("reads all known Games in two sliced calls and fails for both December 20 upgrades", async () => {
    const { conn, calls } = world({ "block-puzzle": { deployed: 60 }, vanguard: { deployed: 61 } });
    const report = await sweep(conn);
    assert.deepEqual(calls, [
      [ids.map(programDataOf), PROGRAM_DATA_SLICE],
      [ids.map(gameRecordOf), GAME_LISTING_SLICE, 90],
    ]);
    assert.equal(report.listings.length, 2);
    for (const [i, name] of (["block-puzzle", "vanguard"] as const).entries()) {
      const { level, message } = report.listings[i];
      assert.equal(level, "ERROR");
      assert.ok(message.includes(`Game ${name} is upgraded`));
      assert.ok(message.includes(`pnpm --filter @tesoro/keeper exec tsx scripts/register-game.ts ${games[name]} --list --keypair <admin file> --listed-days 365`));
    }
    assert.deepEqual(sweepOutcome(report), { heartbeat: "fail", exitCode: 1 });
  });

  it("allows expired and unregistered Games but still reports upgrades", async () => {
    const { conn } = world({ holdem: { until: now }, railcar: { missing: true }, vanguard: { deployed: 80 } });
    const all = await checkListings(conn, now);
    assert.deepEqual(all.map(f => f.level), ["ERROR", "ERROR", "ERROR"]);
    assert.match(all[0].message, /holdem is unlisted/);
    assert.ok(all[0].message.includes(`register-game.ts ${games.holdem} --list`));
    assert.match(all[2].message, /railcar is not registered/);
    assert.ok(all[2].message.includes(`register-game.ts ${games.railcar} --keypair`));
    assert.ok(all[2].message.includes(`register-game.ts ${games.railcar} --list`));
    assert.deepEqual(await checkListings(conn, now, `${games.holdem}, ${games.railcar}, ${games.vanguard}`), [all[1]]);
  });

  it("warns at 14 days and stays quiet one second earlier", async () => {
    const { conn } = world({ "trading-duel": { until: now + fortnight } });
    const listings = await checkListings(conn, now);
    assert.equal(listings.length, 1);
    assert.equal(listings[0].level, "WARN");
    assert.match(listings[0].message, /trading-duel/);
    assert.deepEqual(sweepOutcome({ alerts: [], listings }), { heartbeat: "ok", exitCode: 0 });
    assert.deepEqual(sweepOutcome({ alerts: ["stuck"], listings }), { heartbeat: "ok", exitCode: 1 });
  });

  it("keeps the sweep report and warns once when an RPC read fails", async () => {
    const report = await sweep({ ...world().conn, getMultipleAccountsInfo: async () => { throw new Error("RPC down\nmore detail"); } });
    assert.equal(report.mode, "db");
    assert.deepEqual(report.listings, [{ level: "WARN", message: "listing check failed: RPC down" }]);
    assert.deepEqual(sweepOutcome(report), { heartbeat: "ok", exitCode: 0 });
  });

  it("keeps an upgrade error when Railcar returns an empty GameRecord", async () => {
    const { conn, accounts } = world({ "block-puzzle": { deployed: 60 } });
    accounts.set(gameRecordOf(games.railcar).toBase58(), Buffer.alloc(0));
    const report = await sweep(conn);
    assert.equal(report.listings.length, 2);
    assert.match(report.listings[0].message, /block-puzzle is upgraded/);
    assert.deepEqual(report.listings[1], { level: "ERROR", message: "GameRecord for railcar is malformed" });
    assert.deepEqual(sweepOutcome(report), { heartbeat: "fail", exitCode: 1 });
  });

  it("isolates a short ProgramData slice from other Games", async () => {
    const { conn, accounts } = world({ vanguard: { deployed: 60 } });
    accounts.set(programDataOf(games.holdem).toBase58(), Buffer.alloc(3));
    const listings = await checkListings(conn, now);
    assert.deepEqual(listings[0], { level: "ERROR", message: "ProgramData for holdem is malformed" });
    assert.match(listings[1].message, /vanguard is upgraded/);
  });

  it("reports expired and missing records even when ProgramData fails", async () => {
    const { conn } = world({ holdem: { until: now }, railcar: { missing: true } });
    conn.getMultipleAccountsInfoAndContext = async () => { throw new Error("slot read failed\nmore detail"); };
    const report = await sweep(conn);
    assert.deepEqual(report.listings.filter(f => f.level === "WARN"), [{ level: "WARN", message: "listing check failed: slot read failed" }]);
    const errors = report.listings.filter(f => f.level === "ERROR");
    assert.equal(errors.length, 2);
    assert.match(errors[0].message, /holdem is unlisted/);
    assert.match(errors[1].message, /railcar is not registered/);
    assert.equal(sweepOutcome(report).heartbeat, "fail");
  });

  it("reads a re-listed Game at or after the ProgramData context slot", async () => {
    const { conn, accounts, calls } = world({ vanguard: { deployed: 60 } });
    const read = conn.getMultipleAccountsInfo;
    conn.getMultipleAccountsInfo = async (keys, config) => {
      if (config.minContextSlot === 90) accounts.get(gameRecordOf(games.vanguard).toBase58())!.writeBigUInt64LE(60n, 8);
      return read(keys, config);
    };
    assert.deepEqual(await checkListings(conn, now), []);
    assert.equal(calls.length, 2);
  });
});

describe("where a car is, for the sweep's progress key", () => {
  const departed = (game: PublicKey) => {
    const car = Buffer.alloc(carLen());
    Buffer.from(coder.accountDiscriminator("ManySeatMatch")).copy(car);
    game.toBuffer().copy(car, carFieldAt("game"));
    car[carFieldAt("stage")] = 1;
    return car;
  };

  it("reads the ride only when asked to: a refund's key comes from core alone", async () => {
    const address = Keypair.generate().publicKey;
    const data = departed(RAILCAR_PROGRAM_ID);
    assert.equal(decodeCar(address, data).stage, "departed");
    const down = async () => {
      throw new Error("rollup down");
    };
    await assert.rejects(carProgressKey(address, data, down), /rollup down/);
    assert.match(await carProgressKey(address, data, null), /^car:departed:/);
    assert.equal(await carProgressKey(address, data, async () => "7:-:-"), `${await carProgressKey(address, data, null)}:7:-:-`);
  });
});
