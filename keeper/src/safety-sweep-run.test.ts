import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { fileSweepStore, type Head, type SweepDeps, type SweepState, type SweepStore } from "./safety-sweep.ts";
import { runSweep } from "./safety-sweep-run.ts";

/**
 * The sweep as `safety-sweep-cli` runs it (`runSweep`: the CLI's own function, with its state file and its poster built from
 * NOTIFY_URL), against an alert endpoint that accepts the connection and never answers. Only the chain is replaced.
 */
const T0 = 1_800_000_000;
const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const quietChain = (heads: Head[] = []): SweepDeps => ({
  scan: async () => heads,
  committed: async () => false,
  progress: async () => "active",
  finalize: async () => undefined,
  finish: async () => undefined,
  refund: async () => undefined,
});
const sixteen = Array.from({ length: 16 }, (_, i) => ({ key: `sweep:${key(i + 1).toBase58()}`, title: "Safety sweep: a Match is stuck", detail: `Match ${i + 1} is stuck` }));

describe("the sweep run with an alert endpoint that never answers", () => {
  let silent: Server;
  let url = "";
  let asked = 0;
  before(async () => {
    silent = createServer(() => void asked++);
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(silent.address() as AddressInfo).port}/api/notify/`;
  });
  after(() => {
    silent.closeAllConnections();
    silent.close();
  });

  it("saves its progress and all sixteen pending alerts before posting any, ends inside its time budget, and keeps the sixteen", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "sweep-run-")), "safety-sweep.json");
    const file = fileSweepStore(path);
    file.save({ seen: {}, outbox: sixteen });
    const onDisk = () => JSON.parse(readFileSync(path, "utf8")) as SweepState;
    // what the state file held when the first post went out
    let atFirstPost: SweepState | null = null;
    const store: SweepStore = { load: file.load, save: file.save };
    const m: Head = { address: key(99), game: key(200), stage: "active", joined: true, openedAt: T0 - 60, deadline: T0 + 86_400 };
    const env = { NOTIFY_URL: url, NOTIFY_SECRET: "secret", SWEEP_ALERT_BUDGET_SECS: "2" } as NodeJS.ProcessEnv;
    const watching = (async (...a: Parameters<typeof fetch>) => {
      atFirstPost ??= onDisk();
      return fetch(...a);
    }) as typeof fetch;
    const started = Date.now();
    const report = await runSweep(quietChain([m]), store, { now: T0, dryRun: false, full: false }, env, watching);
    const took = Date.now() - started;
    assert.ok(took < 10_000, `ended in ${took} ms: sixteen 15 s timeouts in a row would be 240 s, the unit's whole limit`);
    assert.ok(asked >= 1, "the endpoint was really asked");
    assert.ok(atFirstPost, "a post went out");
    assert.equal((atFirstPost as SweepState).fullScanAt, T0, "the run's progress was on disk before the first post");
    assert.deepEqual((atFirstPost as SweepState).tracked, [m.address.toBase58()]);
    assert.equal((atFirstPost as SweepState).outbox?.length, 16);
    assert.equal(report.undelivered, 16);
    assert.deepEqual(onDisk().outbox, sixteen, "every alert is still pending, in order, with its text");
    assert.equal(onDisk().fullScanAt, T0);
  });

  it("an endpoint that answers takes them all and the file is left with none", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "sweep-run-")), "safety-sweep.json");
    const store = fileSweepStore(path);
    store.save({ seen: {}, outbox: sixteen });
    const posted: string[] = [];
    const ok = (async (_u: string | URL | Request, init?: RequestInit) => (posted.push(JSON.parse(String(init?.body)).key), new Response(null, { status: 200 }))) as typeof fetch;
    const report = await runSweep(quietChain(), store, { now: T0, dryRun: false, full: false }, { NOTIFY_URL: url, NOTIFY_SECRET: "secret" } as NodeJS.ProcessEnv, ok);
    assert.deepEqual([report.undelivered, posted, store.load().outbox], [0, sixteen.map((a) => a.key), []]);
  });
});
