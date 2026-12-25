import { matchPda, CORE_ID } from "../../app/src/lib/chain/core/pdas.ts";
import { carFieldAt, carLen } from "../../app/src/lib/chain/many-seat.ts";
import { carHeadAt } from "./safety-sweep.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { loadIdl } from "./runtime.ts";
import { Deferred, GRACE_SECS, headOf, LAST_CHANCE_SECS, memorySweepStore, safetySweep, SLICE_LEN, SWEEP_EVERY_SECS, type Head, type SweepDeps } from "./safety-sweep.ts";
import type { GameBuild } from "./build.ts";
import { sweepAlertPoster } from "./alerts.ts";

const { BN } = anchor;
const coder = new anchor.BorshAccountsCoder(loadIdl("tesoro_core"));
const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const bytes = (k: PublicKey) => Array.from(k.toBytes());

describe("reading a Match head from a sliced scan row", () => {
  const party = (n: number) => ({ player: bytes(key(n)), signer: bytes(key(n + 1)), limit_from: new BN(0) });
  /** A MatchState as tesoro_core writes it (the IDL's own encoder), so a layout change fails here. */
  const matchBytes = (o: { joined: boolean; stage: "Open" | "Active" | "Closed" }) =>
    coder.encode("MatchState", {
      bump: 254,
      rules_version: 2,
      inner: {
        id: { opener: bytes(key(3)), n: new BN(9) },
        meta: { private: false, asset: 1 },
        game: bytes(key(7)),
        settle_authority: bytes(key(8)),
        deploy_slot: new BN(5),
        entry: new BN(5_000_000),
        opened_at: new BN(1_700_000_100),
        deadline: new BN(1_700_086_500),
        deadline_abs: new BN(1_700_172_900),
        a: party(20),
        b: o.joined ? party(30) : null,
        paired_at: new BN(o.joined ? 1_700_000_200 : 0),
        tournament: new BN(o.joined ? 4 : 0),
        stage: { [o.stage]: {} },
        kind: null,
      },
      listing_epoch: 1,
      payer: key(40), opponent: null,
    });

  it("agrees with the program's own bytes, for an unjoined and a joined Match in every stage", async () => {
    for (const joined of [false, true]) {
      for (const stage of ["Open", "Active", "Closed"] as const) {
        const data = Buffer.concat([Buffer.from(await matchBytes({ joined, stage })), Buffer.alloc(SLICE_LEN)]);
        const h = headOf(matchPda(key(3), 9n), data.subarray(0, SLICE_LEN));
        assert.ok(h, `${joined} ${stage}`);
        assert.equal(h.stage, stage.toLowerCase());
        assert.equal(h.joined, joined);
        assert.equal(h.deadline, 1_700_086_500);
        assert.equal(h.openedAt, 1_700_000_100);
        assert.equal(h.game.toBase58(), key(7).toBase58());
        assert.equal(h.opener?.toBase58(), key(3).toBase58());
        assert.deepEqual(h.opened, { slot: 5n });
      }
    }
  });

  it("skips legacy Match and car addresses with current bytes", async () => {
    const n = Buffer.alloc(8);
    n.writeBigUInt64LE(9n);
    const old = PublicKey.findProgramAddressSync([Buffer.from("match"), key(3).toBuffer(), n], CORE_ID)[0];
    const current = matchPda(key(3), 9n);
    const match = await matchBytes({ joined: true, stage: "Closed" });
    const car = Buffer.alloc(carLen());
    Buffer.from(coder.accountDiscriminator("ManySeatMatch")).copy(car);
    key(3).toBuffer().copy(car, carFieldAt("opener"));
    n.copy(car, carFieldAt("n"));
    assert.deepEqual([old, current].map(k => [!!headOf(k, match), !!carHeadAt(k, car)]), [[false, false], [true, true]]);
  });

  it("fits the longest Match (a joined one) in the slice, with the stage byte inside it", async () => {
    assert.ok((await matchBytes({ joined: true, stage: "Closed" })).length >= SLICE_LEN - 20);
  });

  it("ignores rows that are not Match accounts", () => {
    assert.equal(headOf(key(1), Buffer.alloc(SLICE_LEN, 1)), null);
  });
});

// ---- the sweep ----------------------------------------------------------------------------------------------------

const T0 = 1_800_000_000;
const head = (n: number, over: Partial<Head> = {}): Head => ({ address: key(n), game: key(200), stage: "active", joined: true, openedAt: T0 - 3600, deadline: T0 + 86_400, ...over });

/** A fake chain: `progress[address]` is the Match's state key (null once closed away); sends are recorded. */
function fake(heads: Head[], opts: { committed?: Set<string>; failing?: Set<string>; stuck?: Set<string>; waiting?: Map<string, "untabled" | "unbegun"> } = {}) {
  const sent: string[] = [];
  const progress = new Map<string, string | null>(heads.map((h) => [h.address.toBase58(), h.stage]));
  const name = (a: PublicKey) => a.toBase58().slice(0, 4);
  const deps: SweepDeps = {
    scan: async () => heads.filter((h) => progress.get(h.address.toBase58()) !== null),
    committed: async (h) => !!opts.committed?.has(h.address.toBase58()),
    progress: async (a) => progress.get(a.toBase58()) ?? null,
    finalize: async (h) => {
      sent.push(`finalize ${name(h.address)}`);
      if (opts.failing?.has(h.address.toBase58())) throw new Error("boom");
      progress.set(h.address.toBase58(), "closed");
    },
    finish: async (a) => {
      sent.push(`finish ${name(a)}`);
      if (opts.failing?.has(a.toBase58())) throw new Error("boom");
      if (!opts.stuck?.has(a.toBase58())) progress.set(a.toBase58(), null);
    },
    refund: async (h) => {
      sent.push(`refund ${name(h.address)}`);
      progress.set(h.address.toBase58(), "closed");
    },
    waiting: async (h) => opts.waiting?.get(h.address.toBase58()) ?? null,
    refundUntabled: async (h) => {
      sent.push(`refundUntabled ${name(h.address)}`);
      progress.set(h.address.toBase58(), "closed");
    },
  };
  return { deps, sent, progress };
}
const run = (deps: SweepDeps, store: ReturnType<typeof memorySweepStore>, now: number, dryRun = false) => safetySweep(deps, store, { now, dryRun });

describe("the safety sweep: a Match whose result never reached base", () => {
  it("has its commit repeated every 5 minutes, without backing off, until base holds it", async () => {
    const h = head(1);
    const committed = new Set<string>();
    const { deps, sent } = fake([h], { committed });
    const asked: number[] = [];
    let now = T0;
    deps.dbMatches = async () => [h.address];
    deps.readHeads = async () => ({ heads: [h], gone: [] });
    deps.markGone = async () => {};
    deps.resend = async () => (asked.push(now - T0), true);
    const store = memorySweepStore();
    for (const at of [0, 300, 600, 900]) await run(deps, store, (now = T0 + at));
    assert.deepEqual(asked, [0, 300, 600, 900]);
    await run(deps, store, T0 + 1200, true);
    assert.equal(asked.length, 4, "a dry run sends nothing");
    deps.resend = async () => { throw new Error("the Sponsor cannot pay"); };
    await run(deps, store, T0 + 1500);
    committed.add(h.address.toBase58());
    for (const at of [1800, 1800 + GRACE_SECS]) await run(deps, store, T0 + at);
    assert.deepEqual(sent, [`finalize ${h.address.toBase58().slice(0, 4)}`, `finish ${h.address.toBase58().slice(0, 4)}`]);
  });
});

describe("the safety sweep: a Match whose result is committed", () => {
  it("waits out the grace after first seeing the commit, then finalizes and finishes it", async () => {
    const h = head(1);
    const { deps, sent } = fake([h], { committed: new Set([h.address.toBase58()]) });
    const store = memorySweepStore();
    const first = await run(deps, store, T0);
    assert.deepEqual(sent, []);
    assert.equal(first.candidates[0].action, "wait");
    await run(deps, store, T0 + GRACE_SECS - 1);
    assert.deepEqual(sent, []);
    const third = await run(deps, store, T0 + GRACE_SECS);
    assert.deepEqual(sent, [`finalize ${h.address.toBase58().slice(0, 4)}`, `finish ${h.address.toBase58().slice(0, 4)}`]);
    assert.equal(third.candidates[0].action, "send");
    assert.deepEqual(store.load().seen, {}, "a finished Match leaves no state");
  });

  it("does nothing for an Active Match with no committed result, and for one younger than the grace", async () => {
    const quiet = head(1);
    const young = head(2, { openedAt: T0 - 60 });
    const { deps, sent } = fake([quiet, young], { committed: new Set([young.address.toBase58()]) });
    const store = memorySweepStore();
    const r = await run(deps, store, T0 + 60);
    assert.deepEqual(sent, []);
    assert.deepEqual(r.candidates.map((c) => c.address.toBase58()), [], "neither is a candidate");
    assert.deepEqual(store.load().seen, {});
  });
});

describe("the safety sweep: a departed car", () => {
  const car = (n: number, departedAt: number) => head(n, { car: { seated: 5, minSeats: 2, firstMinAt: departedAt - 600, departedAt, refundAfter: T0 + 86_400 } });

  it("stays tracked while its ride is younger than the timeout, so a run between hourly scans still finds it", async () => {
    const young = car(1, T0 - 60);
    const { deps, sent } = fake([young]);
    const store = memorySweepStore();
    await run(deps, store, T0);
    assert.deepEqual(sent, []);
    assert.deepEqual(Object.keys(store.load().seen), [young.address.toBase58()]);
  });

  it("is dropped once it is closed away", async () => {
    const young = car(1, T0 - 60);
    const { deps } = fake([young]);
    const store = memorySweepStore();
    await run(deps, store, T0);
    const closed = { ...young, stage: "closed" as const };
    const { deps: after } = fake([closed]);
    await run({ ...after, scan: async () => [] }, store, T0 + 30);
    assert.deepEqual(store.load().seen, {});
  });
});

describe("the safety sweep: a Closed Match nobody closed", () => {
  it("closes it once it has been Closed for the grace", async () => {
    const h = head(1, { stage: "closed" });
    const { deps, sent } = fake([h]);
    const store = memorySweepStore();
    await run(deps, store, T0);
    assert.deepEqual(sent, []);
    await run(deps, store, T0 + GRACE_SECS);
    assert.deepEqual(sent, [`finish ${h.address.toBase58().slice(0, 4)}`]);
  });

  it("skips a Match another actor finished between the scan and the send", async () => {
    const h = head(1, { stage: "closed" });
    const { deps, sent, progress } = fake([h]);
    const store = memorySweepStore();
    await run(deps, store, T0);
    progress.set(h.address.toBase58(), null);
    const r = await run(deps, store, T0 + GRACE_SECS);
    assert.deepEqual(sent, []);
    assert.deepEqual(r.candidates, []);
    assert.deepEqual(store.load().seen, {}, "its state is dropped");
  });
});

describe("the safety sweep: an Open Match nobody joined", () => {
  it("refunds it as soon as its deadline has passed, with no grace, then closes it", async () => {
    const h = head(1, { stage: "open", joined: false, deadline: T0 - 1 });
    const { deps, sent } = fake([h]);
    await run(deps, memorySweepStore(), T0);
    assert.deepEqual(sent, [`refund ${h.address.toBase58().slice(0, 4)}`, `finish ${h.address.toBase58().slice(0, 4)}`]);
  });

  it("refunds an Open Match nobody backed too, as the old loop did", async () => {
    const plain = head(2, { stage: "open", joined: false, deadline: T0 - 1 });
    const { deps, sent } = fake([plain]);
    await run(deps, memorySweepStore(), T0);
    assert.deepEqual(sent, [`refund ${plain.address.toBase58().slice(0, 4)}`, `finish ${plain.address.toBase58().slice(0, 4)}`]);
  });

  it("refunds it at the deadline itself: core refuses a join and accepts the refund from that second", async () => {
    const h = head(1, { stage: "open", joined: false, deadline: T0 });
    const before = fake([h]);
    await run(before.deps, memorySweepStore(), T0 - 1);
    assert.deepEqual(before.sent, []);
    const at = fake([h]);
    await run(at.deps, memorySweepStore(), T0);
    assert.deepEqual(at.sent, [`refund ${h.address.toBase58().slice(0, 4)}`, `finish ${h.address.toBase58().slice(0, 4)}`]);
  });

  it("leaves alone an Open Match before its deadline", async () => {
    const early = head(1, { stage: "open", joined: false, deadline: T0 + 5 });
    const { deps, sent } = fake([early]);
    const r = await run(deps, memorySweepStore(), T0);
    assert.deepEqual(sent, []);
    assert.deepEqual(r.candidates, []);
  });
});

describe("the safety sweep: a Match that does not move", () => {
  it("alerts after two sends that left it at the same place, and retries it only hourly", async () => {
    const h = head(1, { stage: "closed" });
    const { deps, sent } = fake([h], { stuck: new Set([h.address.toBase58()]) });
    const store = memorySweepStore();
    await run(deps, store, T0);
    await run(deps, store, T0 + GRACE_SECS); // first try
    const second = await run(deps, store, T0 + GRACE_SECS + 300); // second try, still at the same place
    assert.equal(sent.length, 2);
    assert.equal(second.alerts.length, 0, "the second send has just gone out; the third sweep judges it");
    const third = await run(deps, store, T0 + GRACE_SECS + 600);
    assert.equal(sent.length, 2, "not retried inside the hour");
    assert.equal(third.alerts.length, 1);
    assert.match(third.alerts[0], /stuck/);
    assert.equal(third.candidates[0].action, "stuck");
    const fourth = await run(deps, store, T0 + GRACE_SECS + 900);
    assert.equal(fourth.alerts.length, 1, "still reported, so the unit keeps failing");
    assert.equal(fourth.newAlerts.length, 0, "but only announced once");
  });

  it("a stuck alert whose delivery fails is posted again on the next sweep until the app takes it", async () => {
    const m = head(1);
    const f = fake([m], { committed: new Set([m.address.toBase58()]), stuck: new Set([m.address.toBase58()]) });
    const posted: string[] = [];
    let down = true;
    const notify = sweepAlertPoster("https://app.example/api/notify/", "secret", (async (_u: string | URL | Request, init?: RequestInit) => {
      if (down) throw new Error("timed out");
      posted.push(JSON.parse(String(init?.body)).key);
      return new Response(null, { status: 200 });
    }) as typeof fetch);
    const store = memorySweepStore();
    let raised = 0;
    for (let i = 0; i < 6; i++) raised += (await safetySweep(f.deps, store, { now: T0 + i * 300, notify })).newAlerts.length;
    assert.equal(raised, 1);
    assert.equal(store.load().outbox?.length, 1);
    down = false;
    await safetySweep(f.deps, store, { now: T0 + 6 * 300, notify });
    await safetySweep(f.deps, store, { now: T0 + 7 * 300, notify });
    assert.deepEqual(posted, [`sweep:${m.address.toBase58()}`]);
  });

  it("retries an alerted Match after an hour, and clears the alert once it moves", async () => {
    const h = head(1, { stage: "closed" });
    const { deps, sent, progress } = fake([h], { stuck: new Set([h.address.toBase58()]) });
    const store = memorySweepStore();
    await run(deps, store, T0);
    await run(deps, store, T0 + GRACE_SECS);
    await run(deps, store, T0 + GRACE_SECS + 300);
    await run(deps, store, T0 + GRACE_SECS + 600); // alerted
    const hourLater = await run(deps, store, T0 + GRACE_SECS + 300 + 3600);
    assert.equal(sent.length, 3, "retried so it can recover");
    assert.equal(hourLater.alerts.length, 1, "still stuck until it moves");
    progress.set(h.address.toBase58(), null); // a retry finally closed it
    const after = await run(deps, store, T0 + GRACE_SECS + 300 + 3900);
    assert.deepEqual(after.alerts, []);
  });

  it("does not alert on a Match that moved since the last try ", async () => {
    const h = head(1, { stage: "closed" });
    const { deps, sent, progress } = fake([h], { stuck: new Set([h.address.toBase58()]) });
    const store = memorySweepStore();
    await run(deps, store, T0);
    await run(deps, store, T0 + GRACE_SECS);
    progress.set(h.address.toBase58(), "closed:a"); // a step landed
    await run(deps, store, T0 + GRACE_SECS + 300);
    progress.set(h.address.toBase58(), "closed:b");
    const next = await run(deps, store, T0 + GRACE_SECS + 600);
    assert.equal(sent.length, 3, "tried again each time");
    assert.deepEqual(next.alerts, []);
  });

  it("does not call a Match stuck after one transient failure: it is retried on the next sweep", async () => {
    const h = head(1, { stage: "closed" });
    const { deps, sent } = fake([h], { failing: new Set([h.address.toBase58()]) });
    const store = memorySweepStore();
    await run(deps, store, T0);
    for (let i = 1; i <= 3; i++) {
      const r = await run(deps, store, T0 + GRACE_SECS + 300 * i);
      assert.deepEqual(r.alerts, [], `sweep ${i}`);
    }
    assert.equal(sent.length, 3, "every sweep sent it again");
  });

  it("alerts when the send keeps failing for half an hour", async () => {
    const h = head(1, { stage: "closed" });
    const { deps, sent } = fake([h], { failing: new Set([h.address.toBase58()]) });
    const store = memorySweepStore();
    await run(deps, store, T0);
    let last = await run(deps, store, T0 + GRACE_SECS);
    for (let i = 1; i <= 7; i++) last = await run(deps, store, T0 + GRACE_SECS + 300 * i);
    assert.equal(last.alerts.length, 1);
    assert.ok(sent.length < 9, "stops hammering once alerted");
  });
});

describe("the safety sweep: a send the spend cap held back", () => {
  it("is not a try: the next sweep sends it instead of calling it stuck", async () => {
    const h = head(1, { stage: "closed" });
    const { deps, sent } = fake([h]);
    let capped = true;
    const finish = deps.finish;
    deps.finish = async (a) => {
      if (capped) throw new Deferred("hourly spend cap reached");
      return finish(a);
    };
    const store = memorySweepStore();
    await run(deps, store, T0);
    const held = await run(deps, store, T0 + GRACE_SECS);
    assert.deepEqual(held.alerts, []);
    capped = false;
    const later = await run(deps, store, T0 + GRACE_SECS + 300);
    assert.deepEqual(later.alerts, []);
    assert.equal(sent.length, 1);
  });
});

describe("the safety sweep: --dry-run", () => {
  it("lists candidates and what it would do, sends nothing and saves nothing", async () => {
    const stale = head(1, { stage: "closed" });
    const refund = head(2, { stage: "open", joined: false, deadline: T0 - 1 });
    const { deps, sent } = fake([stale, refund]);
    const store = memorySweepStore({ seen: { [stale.address.toBase58()]: { since: T0 } } });
    const before = JSON.stringify(store.load());
    const r = await run(deps, store, T0 + GRACE_SECS, true);
    assert.deepEqual(sent, []);
    assert.deepEqual(r.candidates.map((c) => [c.case, c.action]), [["finish", "send"], ["refund", "send"]]);
    assert.deepEqual(r.scanned, { closed: 1, open: 1 });
    assert.equal(JSON.stringify(store.load()), before);
  });
});

// ---- candidates from the database ---------------------------------------------------------------------------------

/** The fake chain plus a database: `db` lists the Matches it knows; `scans` and `reads` count the chain calls. */
function withDb(heads: Head[], db: Head[], opts: { committed?: Set<string>; dbFails?: boolean; waiting?: Map<string, "untabled" | "unbegun"> } = {}) {
  const base = fake(heads, { committed: opts.committed, waiting: opts.waiting });
  const calls = { committed: 0, scans: 0, reads: [] as string[][], gone: [] as string[] };
  const deps: SweepDeps = {
    ...base.deps,
    committed: async (h) => {
      calls.committed++;
      return base.deps.committed(h);
    },
    scan: async () => {
      calls.scans++;
      return base.deps.scan();
    },
    dbMatches: async () => {
      if (opts.dbFails) throw new Error("database down");
      return db.map((h) => h.address);
    },
    readHeads: async (addresses) => {
      calls.reads.push(addresses.map((a) => a.toBase58()));
      const live = (await base.deps.scan()).filter((h) => addresses.some((a) => a.equals(h.address)));
      return { heads: live, gone: addresses.filter((a) => !live.some((h) => h.address.equals(a))) };
    },
    markGone: async (addresses) => void calls.gone.push(...addresses.map((a) => a.toBase58())),
  };
  return { ...base, deps, calls };
}

describe("the safety sweep: candidates from the database", () => {
  it("a 5-minute run reads only the database's Matches by address and scans nothing", async () => {
    const known = head(1, { stage: "closed" });
    const unknown = head(2, { stage: "closed" });
    const { deps, calls, sent } = withDb([known, unknown], [known]);
    const r = await run(deps, memorySweepStore({ seen: {}, fullScanAt: T0 - 60 }), T0);
    assert.equal(r.mode, "db");
    assert.equal(calls.scans, 0);
    assert.deepEqual(calls.reads, [[known.address.toBase58()]]);
    assert.deepEqual(r.candidates.map((c) => c.address.toBase58()), [known.address.toBase58()]);
    assert.deepEqual(sent, []);
  });

  it("tells the database about a Match whose account is gone, and keeps no state for it", async () => {
    const gone = head(1);
    const { deps, calls, progress } = withDb([gone], [gone]);
    progress.set(gone.address.toBase58(), null);
    const store = memorySweepStore({ seen: { [gone.address.toBase58()]: { since: T0 - 900 } }, fullScanAt: T0 - 60 });
    await run(deps, store, T0);
    assert.deepEqual(calls.gone, [gone.address.toBase58()]);
    assert.deepEqual(store.load().seen, {});
  });

  it("the hourly run scans the chain, finishes what it finds, and alerts on a Match the database missed", async () => {
    const known = head(1, { stage: "closed" });
    const missed = head(2, { stage: "closed" });
    const { deps, calls } = withDb([known, missed], [known]);
    const store = memorySweepStore({ seen: {}, fullScanAt: T0 - 3600 });
    const r = await run(deps, store, T0);
    assert.equal(r.mode, "full");
    assert.equal(calls.scans, 1);
    assert.deepEqual(r.dbMisses, [missed.address.toBase58()]);
    assert.equal(r.candidates.length, 2);
    assert.equal(store.load().fullScanAt, T0);
    // the alert waits in the saved state until the app takes it, like the sweep's other alerts
    const again = memorySweepStore({ seen: {}, fullScanAt: T0 - 3600 });
    const posted: string[] = [];
    const down = await safetySweep(deps, again, { now: T0, notify: async () => false });
    assert.deepEqual([down.undelivered, again.load().outbox?.map((o) => o.key)], [1, [`sweep-db-miss:${missed.address.toBase58()}`]]);
    const up = await safetySweep(deps, again, { now: T0 + 300, notify: async (o) => (posted.push(o.title), true) });
    assert.deepEqual([up.undelivered, again.load().outbox, posted], [0, [], ["Safety sweep: the database missed a Match"]]);
  });

  it("the hourly sweep keeps working without marking anyone gone when confirmation fails", async () => {
    const current = head(1, { stage: "closed" });
    const unlisted = head(2);
    const { deps, calls } = withDb([current], [current, unlisted]);
    deps.readHeads = async addresses => {
      calls.reads.push(addresses.map(a => a.toBase58()));
      throw new Error("RPC unavailable");
    };
    const report = await run(deps, memorySweepStore(), T0);
    assert.deepEqual(calls.reads, [[unlisted.address.toBase58()]]);
    assert.deepEqual(calls.gone, []);
    assert.deepEqual(report.candidates.map(c => c.address), [current.address]);
  });

  it("a Match with nothing to do is not a miss", async () => {
    const quiet = head(1, { openedAt: T0 - 30 });
    const { deps } = withDb([quiet], []);
    const r = await run(deps, memorySweepStore(), T0);
    assert.deepEqual(r.dbMisses, []);
  });

  it("a Match the webhook never delivered is finished within 1 h 15 min of 5-minute runs", async () => {
    const missed = head(1, { stage: "closed" });
    const { deps, sent, progress } = withDb([missed], []);
    const store = memorySweepStore();
    let sentAt: number | null = null;
    // The last hourly scan was 10 minutes before the Match settled; ticks follow every 5 minutes.
    store.save({ seen: {}, fullScanAt: T0 - 600 });
    for (let t = T0; t <= T0 + 75 * 60 && sentAt === null; t += 300) {
      await run(deps, store, t);
      if (sent.length) sentAt = t - T0;
    }
    assert.ok(sentAt !== null && sentAt <= 75 * 60, `sent at ${sentAt}`);
    assert.ok(sentAt >= 60 * 60 - 600, "not before the hourly scan found it");
    assert.equal(progress.get(missed.address.toBase58()), null);
  });

  it("falls back to the full scan when the database cannot be read", async () => {
    const h = head(1, { stage: "closed" });
    const { deps, calls } = withDb([h], [], { dbFails: true });
    const r = await run(deps, memorySweepStore({ seen: {}, fullScanAt: T0 - 60 }), T0);
    assert.equal(r.mode, "fallback");
    assert.equal(calls.scans, 1);
    assert.equal(r.candidates.length, 1);
    assert.deepEqual(r.dbMisses, []);
  });

  it("runs the full scan every time when deps have no database", async () => {
    const { deps } = fake([head(1, { stage: "closed" })]);
    const r = await run(deps, memorySweepStore({ seen: {}, fullScanAt: T0 - 60 }), T0);
    assert.equal(r.mode, "full");
  });

  it("dry-run saves nothing and tells the database nothing", async () => {
    const gone = head(1);
    const { deps, calls, progress } = withDb([gone], [gone]);
    progress.set(gone.address.toBase58(), null);
    const store = memorySweepStore({ seen: {}, fullScanAt: T0 - 3600 });
    await run(deps, store, T0, true);
    assert.deepEqual(calls.gone, []);
    assert.equal(store.load().fullScanAt, T0 - 3600);
  });
});

describe("the safety sweep: an Active Match with no result backs off", () => {
  const zombie = () => head(1, { openedAt: T0 - 3600 });

  it("is asked about at 5, 15, 30 minutes, then left to the hourly scan", async () => {
    const z = zombie();
    const { deps, calls } = withDb([z], [z]);
    const store = memorySweepStore({ seen: {}, fullScanAt: T0 });
    const checkedAt: number[] = [];
    for (let t = T0; t < T0 + 2 * 3600; t += 300) {
      const before = calls.committed;
      await run(deps, store, t);
      if (calls.committed > before) checkedAt.push((t - T0) / 60);
    }
    // 0, +5, +20 (15 later), +50 (30 later); the hourly scan at 60 asks again, then the schedule restarts from there.
    assert.deepEqual(checkedAt.slice(0, 4), [0, 5, 20, 50]);
    assert.ok(checkedAt.includes(60), "the hourly scan asks regardless");
    assert.ok(calls.committed <= 8, `asked ${calls.committed} times in 2 hours`);
  });

  it("finds a result that commits during the back-off by the next hourly scan, and finishes it", async () => {
    const z = zombie();
    const committed = new Set<string>();
    const { deps, sent } = withDb([z], [z], { committed });
    const store = memorySweepStore({ seen: {}, fullScanAt: T0 });
    for (let t = T0; t <= T0 + 3 * 3600 && !sent.length; t += 300) {
      if (t === T0 + 3300) committed.add(z.address.toBase58());
      await run(deps, store, t);
    }
    assert.equal(sent.length, 2, "finalize and finish went out");
  });

  it("asks again at once when the Match changes (a new deadline)", async () => {
    const z = zombie();
    const { deps, calls } = withDb([z], [z]);
    const store = memorySweepStore({ seen: {}, fullScanAt: T0 });
    await run(deps, store, T0);
    await run(deps, store, T0 + 300);
    assert.equal(calls.committed, 2);
    z.deadline += 600;
    await run(deps, store, T0 + 360);
    assert.equal(calls.committed, 3);
  });

  it("does not ask a Match the sweep has no reason to look at", async () => {
    const young = head(1, { openedAt: T0 - 30 });
    const { deps, calls } = withDb([young], [young]);
    await run(deps, memorySweepStore({ seen: {}, fullScanAt: T0 }), T0);
    assert.equal(calls.committed, 0);
  });
});

describe("the safety sweep: an Active Match past its deadline with no result", () => {
  const late = (n = 1) => head(n, { openedAt: T0 - 7200, deadline: T0 - 1 });
  const short = (h: Head) => h.address.toBase58().slice(0, 4);

  it("is refunded at once, with no grace and no back-off", async () => {
    const z = late();
    const { deps, sent } = withDb([z], [z]);
    const store = memorySweepStore({ seen: {}, fullScanAt: T0, quiet: { [z.address.toBase58()]: { key: `active:${z.deadline}`, asked: 3, next: T0 + 3600 } } });
    const r = await run(deps, store, T0);
    assert.deepEqual(sent, [`refund ${short(z)}`, `finish ${short(z)}`]);
    assert.equal(r.candidates[0].case, "refund");
  });

  it("is not refunded before its deadline", async () => {
    const z = head(1, { openedAt: T0 - 7200, deadline: T0 + 1 });
    const { deps, sent } = fake([z]);
    await run(deps, memorySweepStore(), T0);
    assert.deepEqual(sent, []);
  });

  // From its deadline core refuses every result (`settle`: Expired), so a refund is the only way the Match ends.
  it("is refunded even when the Table holds its result: core would refuse the finalize", async () => {
    for (const at of [0, 1]) {
      const z = head(1, { openedAt: T0 - 7200, deadline: T0 });
      const { deps, sent } = fake([z], { committed: new Set([z.address.toBase58()]) });
      const r = await run(deps, memorySweepStore(), T0 + at);
      assert.deepEqual(sent, [`refund ${short(z)}`, `finish ${short(z)}`], `at the deadline + ${at} s`);
      assert.equal(r.candidates[0].case, "refund");
    }
  });

  it("is refunded when the sweep had been waiting out the finalize grace and the deadline came first", async () => {
    const z = head(1, { openedAt: T0 - 7200, deadline: T0 + GRACE_SECS + SWEEP_EVERY_SECS + 100 });
    const { deps, sent, progress } = fake([z], { committed: new Set([z.address.toBase58()]), failing: new Set([z.address.toBase58()]) });
    const store = memorySweepStore();
    await run(deps, store, T0);
    assert.deepEqual(sent, [], "first seen with time to spare: the Players' pages get the grace");
    await run(deps, store, T0 + GRACE_SECS);
    assert.deepEqual(sent, [`finalize ${short(z)}`], "the finalize failed");
    sent.length = 0;
    await run(deps, store, z.deadline);
    assert.deepEqual(sent, [`refund ${short(z)}`, `finish ${short(z)}`]);
    assert.equal(progress.get(z.address.toBase58()), "closed");
  });

  it("does not read the Table at all: nothing it holds changes what core allows", async () => {
    const z = late(1);
    const other = head(2, { stage: "closed" });
    const base = fake([z, other]);
    const deps: SweepDeps = { ...base.deps, committed: async () => { throw new Error("rpc down"); } };
    const store = memorySweepStore();
    await run(deps, store, T0);
    assert.deepEqual(base.sent, [`refund ${short(z)}`, `finish ${short(z)}`]);
    await run(deps, store, T0 + GRACE_SECS);
    assert.deepEqual(base.sent.slice(2), [`finish ${short(other)}`]);
  });

  it("dry-run reports the refund it would send and sends nothing", async () => {
    const z = late();
    const { deps, sent } = fake([z]);
    const r = await run(deps, memorySweepStore(), T0, true);
    assert.deepEqual(sent, []);
    assert.deepEqual([r.candidates[0].case, r.candidates[0].action], ["refund", "send"]);
  });
});

describe("the safety sweep: no back-off spans the rest of the settlement window", () => {
  it("a result that commits late in a quiet Match's back-off is still met and settled before the deadline", async () => {
    const m = head(1, { deadline: T0 + 40 * 60 });
    const committed = new Set<string>();
    const d = withDb([m], [m], { committed });
    const store = memorySweepStore({ seen: {}, fullScanAt: T0 });
    // asked at 0, 5 and 20 minutes; the next ask would be at 50 minutes, past the deadline
    for (const min of [0, 5, 10, 15, 20]) await run(d.deps, store, T0 + min * 60);
    assert.equal(store.load().quiet?.[m.address.toBase58()]?.next, m.deadline - LAST_CHANCE_SECS);
    committed.add(m.address.toBase58());
    await run(d.deps, store, m.deadline - LAST_CHANCE_SECS);
    assert.deepEqual(d.sent, [`finalize ${m.address.toBase58().slice(0, 4)}`, `finish ${m.address.toBase58().slice(0, 4)}`]);
  });

  it("inside the last sweeps before the deadline a Match with no result is asked about every run", async () => {
    const m = head(1, { deadline: T0 + LAST_CHANCE_SECS });
    const committed = new Set<string>();
    const d = withDb([m], [m], { committed });
    const store = memorySweepStore({ seen: {}, fullScanAt: T0 });
    await run(d.deps, store, T0);
    await run(d.deps, store, T0 + 300);
    committed.add(m.address.toBase58());
    await run(d.deps, store, T0 + 600);
    assert.equal(d.sent[0], `finalize ${m.address.toBase58().slice(0, 4)}`);
  });

  it("a finalize that keeps failing is retried every sweep once an hourly retry would land after the deadline", async () => {
    const m = head(1, { deadline: T0 + 2 * 3600 });
    const id = m.address.toBase58();
    const failing = new Set([id]);
    const { deps, sent } = fake([m], { committed: new Set([id]), failing });
    const store = memorySweepStore();
    // far from the deadline: six failed sweeps, then left alone for the hour
    for (let i = 0; i <= 9; i++) await run(deps, store, T0 + i * 300);
    const early = sent.length;
    assert.equal((await run(deps, store, T0 + 10 * 300)).candidates[0].action, "stuck");
    assert.equal(sent.length, early, "not retried inside the hour while the window is long");
    // its last try was at most an hour and a sweep before the deadline: every sweep tries again
    const before = sent.length;
    for (const at of [T0 + 3600 + 9 * 300, T0 + 3600 + 10 * 300, T0 + 3600 + 11 * 300]) await run(deps, store, at);
    assert.equal(sent.length - before, 3);
    // the cause clears with minutes to go: it settles
    failing.delete(id);
    await run(deps, store, m.deadline - 300);
    assert.deepEqual(sent.slice(-2), [`finalize ${id.slice(0, 4)}`, `finish ${id.slice(0, 4)}`]);
  });

  it("a stuck finalize becomes a refund at the deadline and is sent at once: the hourly retry belonged to the finalize", async () => {
    const m = head(1, { deadline: T0 + 6 * 3600 });
    const id = m.address.toBase58();
    const { deps, sent } = fake([m], { committed: new Set([id]), failing: new Set([id]) });
    const store = memorySweepStore();
    for (let i = 0; i <= 9; i++) await run(deps, store, T0 + i * 300);
    assert.equal(store.load().seen[id]?.alerted, true);
    // a last failed try 10 minutes before a deadline that is far from the earlier ones
    const state = store.load();
    state.seen[id].lastTryAt = m.deadline - 600;
    store.save(state);
    const r = await run(deps, store, m.deadline);
    assert.deepEqual([r.candidates[0].case, r.candidates[0].action], ["refund", "send"]);
    assert.equal(sent.at(-2), `refund ${id.slice(0, 4)}`);
  });
});

describe("the safety sweep: a result committed close to the deadline", () => {
  it("is finalized without the grace when the grace would end after the deadline", async () => {
    const z = head(1, { deadline: T0 + GRACE_SECS + SWEEP_EVERY_SECS });
    const roomy = head(2, { deadline: T0 + GRACE_SECS + SWEEP_EVERY_SECS + 1 });
    const { deps, sent } = fake([z, roomy], { committed: new Set([z, roomy].map((h) => h.address.toBase58())) });
    await run(deps, memorySweepStore(), T0);
    assert.deepEqual(sent, [`finalize ${z.address.toBase58().slice(0, 4)}`, `finish ${z.address.toBase58().slice(0, 4)}`]);
  });
});

describe("the safety sweep: the Game's build", () => {
  const GAME = key(200);
  const build = (over: Partial<GameBuild> = {}): GameBuild => ({ game: GAME, recordedSlot: 50n, number: 3, listedUntil: T0 + 1000, deploySlot: 50n, ...over });
  const withBuild = (heads: Head[], b: GameBuild, opts: Parameters<typeof fake>[1] = {}, openedNumber = 3) => {
    const f = fake(heads, opts);
    const asked: string[] = [];
    const deps: SweepDeps = { ...f.deps, builds: async () => ({ builds: new Map([[GAME.toBase58(), b]]), alerts: [] }), openedNumber: async (h) => (asked.push(h.address.toBase58()), openedNumber) };
    return { ...f, deps, asked };
  };
  const short = (h: Head) => h.address.toBase58().slice(0, 4);
  const opened = { slot: 50n };

  it("a Match on the build it opened under is left to the usual cases, with no extra read", async () => {
    const m = head(1, { opened });
    const w = withBuild([m], build(), { committed: new Set([m.address.toBase58()]) });
    const r = await run(w.deps, memorySweepStore(), T0);
    assert.deepEqual([r.candidates[0].case, r.candidates[0].action], ["finalize", "wait"]);
    assert.deepEqual(w.asked, []);
  });

  it("after an extension was recorded a Match settles as before", async () => {
    const m = head(1, { opened });
    const w = withBuild([m], build({ deploySlot: 60n, recordedSlot: 60n }), { committed: new Set([m.address.toBase58()]) });
    const store = memorySweepStore();
    await run(w.deps, store, T0);
    await run(w.deps, store, T0 + GRACE_SECS);
    assert.deepEqual(w.sent, [`finalize ${short(m)}`, `finish ${short(m)}`]);
    assert.deepEqual(w.asked.length > 0, true, "the build number it opened under was read");
  });

  it("after an upgrade was recorded every Match of the old build is refunded at once: open, playing, or with a committed result", async () => {
    const playing = head(1, { opened });
    const unjoined = head(2, { opened, stage: "open", joined: false });
    const young = head(3, { opened, openedAt: T0 - 5 });
    const done = head(4, { opened, stage: "closed" });
    const w = withBuild([playing, unjoined, young, done], build({ deploySlot: 60n, recordedSlot: 60n, number: 4, listedUntil: 0 }), { committed: new Set([playing.address.toBase58()]) });
    const store = memorySweepStore();
    await run(w.deps, store, T0);
    assert.deepEqual(w.sent, [playing, unjoined, young].flatMap((h) => [`refund ${short(h)}`, `finish ${short(h)}`]));
    await run(w.deps, store, T0 + GRACE_SECS);
    assert.deepEqual(w.sent.slice(6), [`finish ${short(done)}`], "a Closed Match is only closed");
  });

  it("a car of the old build is refunded too, with the build number its head carries", async () => {
    const car = head(1, { opened: { slot: 50n, number: 3 }, car: { seated: 5, minSeats: 3, firstMinAt: T0 - 100, departedAt: T0 - 30, refundAfter: T0 + 86_400 } });
    const w = withBuild([car], build({ deploySlot: 60n, recordedSlot: 60n, number: 4 }));
    await run(w.deps, memorySweepStore(), T0);
    assert.deepEqual(w.sent, [`refund ${short(car)}`, `finish ${short(car)}`]);
    assert.deepEqual(w.asked, []);
  });

  it("while the record is behind, a committed result waits (not a try) and the deadline refund still goes out", async () => {
    const m = head(1, { opened });
    const expired = head(2, { opened, deadline: T0 - 1 });
    const w = withBuild([m, expired], build({ deploySlot: 60n }), { committed: new Set([m.address.toBase58()]) });
    const store = memorySweepStore();
    for (const at of [0, GRACE_SECS, 2 * GRACE_SECS]) await run(w.deps, store, T0 + at);
    assert.deepEqual(w.sent, [`refund ${short(expired)}`, `finish ${short(expired)}`]);
    const seen = store.load().seen[m.address.toBase58()];
    assert.deepEqual([seen?.tries, seen?.alerted], [undefined, undefined]);
    // the refresh lands: the next sweep finalizes it (it has waited longer than the grace)
    const ok: SweepDeps = { ...w.deps, builds: async () => ({ builds: new Map([[GAME.toBase58(), build({ deploySlot: 60n, recordedSlot: 60n })]]), alerts: [] }) };
    await run(ok, store, T0 + 3 * GRACE_SECS);
    assert.deepEqual(w.sent.slice(2), [`finalize ${short(m)}`, `finish ${short(m)}`]);
  });

  const current = (w: { deps: SweepDeps }): SweepDeps => ({ ...w.deps, builds: async () => ({ builds: new Map([[GAME.toBase58(), build({ deploySlot: 60n, recordedSlot: 60n })]]), alerts: [] }) });

  it("a Match that waited for the record with no result is judged afresh once the record is current: nothing is sent for it", async () => {
    const m = head(1, { opened });
    const w = withBuild([m], build({ deploySlot: 60n }));
    const store = memorySweepStore();
    for (const at of [0, GRACE_SECS, 2 * GRACE_SECS]) await run(w.deps, store, T0 + at);
    assert.equal(store.load().seen[m.address.toBase58()], undefined, "waiting for the build says nothing about its result");
    assert.ok(store.load().buildWait?.[m.address.toBase58()]);
    for (const at of [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) await run(current(w), store, T0 + at * GRACE_SECS);
    assert.deepEqual(w.sent, [], "no finalize was tried for a Match whose Table holds no result");
    assert.equal(store.load().buildWait?.[m.address.toBase58()], undefined);
    assert.equal((await run(current(w), store, T0 + 13 * GRACE_SECS)).alerts.length, 0);
  });

  it("after the wait, a joined Match that never got a table takes the untabled refund, not a finalize", async () => {
    const m = head(1, { opened });
    const w = withBuild([m], build({ deploySlot: 60n }), { waiting: new Map([[m.address.toBase58(), "untabled"]]) });
    const store = memorySweepStore();
    await run(w.deps, store, T0);
    await run(current(w), store, T0 + 300);
    assert.deepEqual(w.sent, [`refundUntabled ${short(m)}`, `finish ${short(m)}`]);
  });

  it("a build wait keeps the Match tracked between hourly scans", async () => {
    const m = head(1, { opened });
    const d = withDb([m], []);
    const deps: SweepDeps = { ...d.deps, builds: async () => ({ builds: new Map([[GAME.toBase58(), build({ deploySlot: 60n })]]), alerts: [] }), openedNumber: async () => 3 };
    const store = memorySweepStore();
    await safetySweep(deps, store, { now: T0, full: true });
    const r = await run(deps, store, T0 + 300);
    assert.equal(r.mode, "db");
    assert.equal(r.scanned.active, 1, "read by address though the database does not list it");
  });

  it("a Match the database never listed stays read after its build wait ends with no result: a late result is settled before the deadline", async () => {
    const m = head(1, { opened, deadline: T0 + 50 * 60 });
    const committed = new Set<string>();
    const d = withDb([m], [], { committed });
    let current = build({ deploySlot: 60n });
    const deps: SweepDeps = { ...d.deps, builds: async () => ({ builds: new Map([[GAME.toBase58(), current]]), alerts: [] }), openedNumber: async () => 3 };
    const store = memorySweepStore();
    // the hourly scan finds it while its Game's record is behind
    await safetySweep(deps, store, { now: T0, full: true });
    // an extension is recorded: the build is current, and the Table holds no result yet
    current = build({ deploySlot: 60n, recordedSlot: 60n });
    for (const min of [5, 10, 15, 20, 25, 30, 35]) assert.equal((await run(deps, store, T0 + min * 60)).scanned.active, 1, `read at ${min} min`);
    assert.deepEqual(d.sent, []);
    // the result commits ten minutes before the deadline; the next hourly scan would come after it
    committed.add(m.address.toBase58());
    const r = await run(deps, store, T0 + 40 * 60);
    assert.equal(r.mode, "db");
    assert.deepEqual(d.sent, [`finalize ${short(m)}`, `finish ${short(m)}`]);
  });

  it("every Match a run read stays read by address until its account is gone, whatever the sweep made of it", async () => {
    const idle = head(1, { stage: "open", joined: false });
    const young = head(2, { openedAt: T0 - 60 });
    const waitingOut = head(3);
    const d = withDb([idle, young, waitingOut], [], { committed: new Set([waitingOut.address.toBase58()]) });
    const store = memorySweepStore();
    await safetySweep(d.deps, store, { now: T0, full: true });
    await run(d.deps, store, T0 + 300);
    assert.deepEqual(d.calls.reads.at(-1)?.sort(), [idle, young, waitingOut].map((h) => h.address.toBase58()).sort());
    d.progress.set(idle.address.toBase58(), null);
    await run(d.deps, store, T0 + 600);
    await run(d.deps, store, T0 + 900);
    assert.deepEqual(d.calls.reads.at(-1)?.sort(), [young, waitingOut].map((h) => h.address.toBase58()).sort(), "a closed account is read once more, then dropped");
  });

  it("build alerts reach the report: announced once while they last, and again after a run without them", async () => {
    const alert = { key: `build-behind:${GAME.toBase58()}`, title: "A Game's build could not be recorded", detail: "refresh_listing did not go through" };
    const upgrade = { key: `listing:${GAME.toBase58()}`, title: "A Game was upgraded", detail: "list_game" };
    const f = fake([]);
    let alerts = [alert];
    const deps: SweepDeps = { ...f.deps, builds: async () => ({ builds: new Map(), alerts }) };
    const store = memorySweepStore();
    const first = await run(deps, store, T0);
    assert.deepEqual([first.buildAlerts, first.newBuildAlerts], [[alert], [alert]]);
    const second = await run(deps, store, T0 + 300);
    assert.deepEqual([second.buildAlerts, second.newBuildAlerts], [[alert], []]);
    alerts = [upgrade];
    assert.deepEqual((await run(deps, store, T0 + 600)).newBuildAlerts, [upgrade], "the upgrade the refresh recorded is told on the run that recorded it");
    alerts = [];
    await run(deps, store, T0 + 900);
    alerts = [alert];
    assert.deepEqual((await run(deps, store, T0 + 1200)).newBuildAlerts, [alert]);
    // a run that could not record the builds neither announces nor forgets
    await run({ ...deps, builds: async () => { throw new Error("rpc down"); } }, store, T0 + 1500);
    assert.deepEqual((await run(deps, store, T0 + 1800)).newBuildAlerts, []);
    // a dry run announces nothing for good: it saves no state
    const dry = memorySweepStore();
    await run(deps, dry, T0, true);
    assert.deepEqual((await run(deps, dry, T0 + 300)).newBuildAlerts, [alert]);
  });

  it("an upgrade alert whose delivery fails stays pending and is delivered on a later run, though the build no longer reports it", async () => {
    const upgrade = { key: `listing:${GAME.toBase58()}`, title: "A Game was upgraded", detail: "list_game" };
    const f = fake([]);
    let alerts = [upgrade];
    const deps: SweepDeps = { ...f.deps, builds: async () => ({ builds: new Map(), alerts }) };
    // the notify endpoint as the CLI posts to it: it times out twice, then answers
    const posted: { key: string; title: string; detail: string; source: string }[] = [];
    let outage = 2;
    const endpoint = (async (_url: string | URL | Request, init?: RequestInit) => {
      if (outage-- > 0) throw new Error("timed out");
      posted.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const notify = sweepAlertPoster("https://app.example/api/notify/", "secret", endpoint);
    const store = memorySweepStore();
    const go = (now: number) => safetySweep(deps, store, { now, notify });
    assert.equal((await go(T0)).undelivered, 1);
    assert.deepEqual(store.load().outbox, [upgrade], "kept with its whole text");
    // the record is current now: the upgrade is no longer in the build report
    alerts = [];
    assert.equal((await go(T0 + 300)).undelivered, 1);
    assert.equal((await go(T0 + 600)).undelivered, 0);
    assert.deepEqual(posted.map((a) => [a.key, a.title, a.detail, a.source]), [[upgrade.key, upgrade.title, upgrade.detail, "safety-sweep"]]);
    await go(T0 + 900);
    assert.equal(posted.length, 1, "delivered once");
    assert.deepEqual(store.load().outbox, []);
  });

  it("a rejected delivery (the app answers 500) keeps the alert pending too; a dry run delivers and keeps nothing", async () => {
    const behind = { key: `build-behind:${GAME.toBase58()}`, title: "A Game's build could not be recorded", detail: "refresh_listing did not go through" };
    const f = fake([]);
    const deps: SweepDeps = { ...f.deps, builds: async () => ({ builds: new Map(), alerts: [behind] }) };
    let status = 500;
    let posts = 0;
    const notify = sweepAlertPoster("https://app.example/api/notify/", "secret", (async () => (posts++, new Response(null, { status }))) as typeof fetch);
    const store = memorySweepStore();
    await safetySweep(deps, store, { now: T0, notify, dryRun: true });
    assert.deepEqual([posts, store.load().outbox], [0, undefined]);
    await safetySweep(deps, store, { now: T0, notify });
    await safetySweep(deps, store, { now: T0 + 300, notify });
    assert.deepEqual([posts, store.load().outbox], [2, [behind]]);
    status = 200;
    await safetySweep(deps, store, { now: T0 + 600, notify });
    await safetySweep(deps, store, { now: T0 + 900, notify });
    assert.deepEqual([posts, store.load().outbox], [3, []], "one alert while the record stays behind, as before");
  });

  it("a car refund reads its place from core alone, and an unreadable place costs only that Match", async () => {
    const car = head(1, { opened: { slot: 50n, number: 3 }, car: { seated: 5, minSeats: 3, firstMinAt: T0 - 100, departedAt: T0 - 30, refundAfter: T0 + 86_400 } });
    const broken = head(2, { opened, stage: "open", joined: false, deadline: T0 - 1 });
    const expired = head(3, { opened, stage: "open", joined: false, deadline: T0 - 1 });
    const w = withBuild([car, broken, expired], build({ deploySlot: 60n, recordedSlot: 60n, number: 4 }));
    const steps: (string | undefined)[] = [];
    let reads = 0;
    const deps: SweepDeps = {
      ...w.deps,
      progress: async (a, step) => {
        if (a.equals(car.address)) steps.push(step);
        if (a.equals(broken.address)) throw new Error("rpc down");
        // the read after the car's refund fails too: the sweep goes on
        if (a.equals(car.address) && ++reads === 2) throw new Error("rollup down");
        return w.deps.progress(a, step);
      },
    };
    const store = memorySweepStore();
    await run(deps, store, T0);
    assert.deepEqual(steps, ["refund", "refund"]);
    assert.deepEqual(w.sent, [`refund ${short(car)}`, `finish ${short(car)}`, `refund ${short(expired)}`, `finish ${short(expired)}`]);
    assert.equal(store.load().seen[broken.address.toBase58()]?.errors, undefined, "an unreadable place is not a failed send");
  });

  it("a failure to read the builds does not stop the sweep", async () => {
    const expired = head(1, { opened, deadline: T0 - 1 });
    const f = fake([expired]);
    await run({ ...f.deps, builds: async () => { throw new Error("rpc down"); } }, memorySweepStore(), T0);
    assert.deepEqual(f.sent, [`refund ${short(expired)}`, `finish ${short(expired)}`]);
  });
});

describe("the safety sweep: an Open Match whose opener is away", () => {
  it("is refunded at once, before its deadline; other Open Matches and paired ones are left alone", async () => {
    const hers = head(1, { stage: "open", joined: false, opener: key(50) });
    const his = head(2, { stage: "open", joined: false, opener: key(51) });
    const paired = head(3, { opener: key(50) });
    const f = fake([hers, his, paired]);
    let asked: Head[] = [];
    const deps: SweepDeps = { ...f.deps, away: async (open) => ((asked = open), new Set([hers.address.toBase58()])) };
    const r = await run(deps, memorySweepStore(), T0);
    assert.deepEqual(asked.map((h) => h.address.toBase58()), [hers, his].map((h) => h.address.toBase58()), "only unjoined Open Matches are asked about");
    assert.deepEqual(f.sent, [`refund ${hers.address.toBase58().slice(0, 4)}`, `finish ${hers.address.toBase58().slice(0, 4)}`]);
    assert.deepEqual(r.candidates.map((c) => c.case), ["refund"]);
  });

  it("a failed read of who is away refunds nobody early and stops nothing", async () => {
    const hers = head(1, { stage: "open", joined: false, opener: key(50) });
    const expired = head(2, { stage: "open", joined: false, deadline: T0 - 1 });
    const f = fake([hers, expired]);
    await run({ ...f.deps, away: async () => { throw new Error("rpc down"); } }, memorySweepStore(), T0);
    assert.deepEqual(f.sent, [`refund ${expired.address.toBase58().slice(0, 4)}`, `finish ${expired.address.toBase58().slice(0, 4)}`]);
  });
});

// ---- many-seat cars (Railcar) -------------------------------------------------------------------------------------

describe("the safety sweep: a joined Match that never got a table (ticket 58)", () => {
  // Opened 20 minutes ago, joined 6 minutes ago: no Assignment, and its Game's table wait is over.
  const untabled = () => head(1, { openedAt: T0 - 1200, deadline: T0 - 360 + 3600 });
  const tag = (h: Head) => h.address.toBase58().slice(0, 4);

  it("sends the Game's refund_untabled at once, then the chunks and close", async () => {
    const h = untabled();
    const { deps, sent } = fake([h], { waiting: new Map([[h.address.toBase58(), "untabled"]]) });
    const r = await run(deps, memorySweepStore(), T0);
    assert.deepEqual(sent, [`refundUntabled ${tag(h)}`, `finish ${tag(h)}`]);
    assert.deepEqual(r.candidates.map((c) => [c.case, c.action]), [["untabled", "send"]]);
  });

  it("checks again on the next run when the first refund did not land", async () => {
    const h = untabled();
    const { deps, sent, progress } = fake([h], { waiting: new Map([[h.address.toBase58(), "untabled"]]) });
    deps.refundUntabled = async (x) => void sent.push(`refundUntabled ${tag(x)}`);
    deps.finish = async (a) => void sent.push(`finish ${tag(head(0, { address: a }))}`);
    const store = memorySweepStore();
    await run(deps, store, T0);
    progress.set(h.address.toBase58(), "active:0:0");
    await run(deps, store, T0 + 300);
    assert.deepEqual(sent.filter((x) => x.startsWith("refundUntabled")).length, 2, "the case is the untabled refund again, not a finalize");
    assert.ok(!sent.some((x) => x.startsWith("finalize")));
  });

  it("does nothing while the table wait still runs", async () => {
    const h = untabled();
    const { deps, sent } = fake([h]);
    const r = await run(deps, memorySweepStore(), T0);
    assert.deepEqual(sent, []);
    assert.deepEqual(r.candidates, []);
  });
});

describe("the safety sweep: an assigned Match that never began (ticket 59)", () => {
  it("is asked about every 5 minutes, not backed off, and is finalized soon after its table moves on", async () => {
    const z = head(1, { openedAt: T0 - 3600 });
    const committed = new Set<string>();
    const { deps, calls, sent } = withDb([z], [z], { committed, waiting: new Map([[z.address.toBase58(), "unbegun"]]) });
    const store = memorySweepStore({ seen: {}, fullScanAt: T0 });
    const checkedAt: number[] = [];
    let sentAt = -1;
    for (let t = T0; t <= T0 + 2 * 3600 && sentAt < 0; t += 300) {
      // The table's next Matches run: base holds a later epoch from 40 minutes on.
      if (t === T0 + 2400) committed.add(z.address.toBase58());
      const before = calls.committed;
      await run(deps, store, t);
      if (calls.committed > before) checkedAt.push((t - T0) / 60);
      if (sent.length && sentAt < 0) sentAt = (t - T0) / 60;
    }
    assert.deepEqual(checkedAt.slice(0, 5), [0, 5, 10, 15, 20]);
    assert.ok(sentAt >= 0 && sentAt <= 40 + GRACE_SECS / 60, `finalized at +${sentAt} min`);
  });
});
