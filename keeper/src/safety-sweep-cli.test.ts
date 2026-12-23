import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Keypair, PublicKey } from "@solana/web3.js";
import { DEVNET_GENESIS } from "./cluster.ts";
import type { SweepState } from "./safety-sweep.ts";

/**
 * `safety-sweep-cli` as its systemd unit starts it: a process of its own, with its state directory, a base layer served on
 * localhost that holds no accounts, and an alert endpoint that accepts every connection and never answers.
 */
const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const sixteen = Array.from({ length: 16 }, (_, i) => ({ key: `sweep:${key(i + 1).toBase58()}`, title: "Safety sweep: a Match is stuck", detail: `Match ${i + 1} is stuck` }));

/** An empty devnet: the genesis hash the keeper insists on, a funded payer, and no account anywhere. */
function emptyChain(): Server {
  const answer = (method: string, params: unknown[]): unknown => {
    const context = { slot: 1000 };
    if (method === "getGenesisHash") return DEVNET_GENESIS;
    if (method === "getBalance") return { context, value: 5_000_000_000 };
    if (method === "getProgramAccounts") return (params[1] as { withContext?: boolean } | undefined)?.withContext ? { context, value: [] } : [];
    if (method === "getMultipleAccounts") return { context, value: (params[0] as string[]).map(() => null) };
    if (method === "getAccountInfo") return { context, value: null };
    if (method === "getSlot") return 1000;
    throw new Error(`the sweep asked the chain for ${method}`);
  };
  return createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const one = (q: { id: unknown; method: string; params?: unknown[] }) => {
        try {
          return { jsonrpc: "2.0", id: q.id, result: answer(q.method, q.params ?? []) };
        } catch (e) {
          return { jsonrpc: "2.0", id: q.id, error: { code: -32601, message: (e as Error).message } };
        }
      };
      const q = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(Array.isArray(q) ? q.map(one) : one(q)));
    });
  });
}

describe("safety-sweep-cli with sixteen alerts pending and an alert endpoint that never answers", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-cli-"));
  const statePath = join(dir, "safety-sweep.json");
  const onDisk = () => JSON.parse(readFileSync(statePath, "utf8")) as SweepState;
  let rpc: Server;
  let silent: Server;
  let atFirstPost: SweepState | null = null;
  let posts = 0;
  const url = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  before(async () => {
    rpc = emptyChain();
    silent = createServer(() => {
      posts++;
      atFirstPost ??= onDisk();
    });
    await Promise.all([rpc, silent].map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r))));
  });
  after(() => {
    for (const s of [rpc, silent]) {
      s.closeAllConnections();
      s.close();
    }
  });

  it("saves the run and the sixteen alerts before it posts, ends well inside the unit's four minutes, and still holds all sixteen", { timeout: 120_000 }, async () => {
    writeFileSync(statePath, JSON.stringify({ seen: {}, outbox: sixteen }));
    // the hourly balance check is not this run's subject: it ran a moment ago
    writeFileSync(join(dir, "balance-check.json"), JSON.stringify({ checkedAt: Date.now(), manager: { open: {}, recovering: {} } }));
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: dir,
      KEEPER_RPC: url(rpc),
      KEEPER_GPA_RPC: url(rpc),
      KEEPER_SECRET_KEY: JSON.stringify(Array.from(Keypair.generate().secretKey)),
      KEEPER_KEYS_FROM_ENV: "1",
      KEEPER_STATE_DIR: dir,
      NOTIFY_URL: `${url(silent)}/api/notify/`,
      NOTIFY_SECRET: "secret",
      SWEEP_ALERT_BUDGET_SECS: "5",
    };
    const started = Date.now();
    const out: string[] = [];
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./safety-sweep-cli.ts", import.meta.url))], { cwd: fileURLToPath(new URL("..", import.meta.url)), env });
    child.stdout.on("data", (d) => out.push(String(d)));
    child.stderr.on("data", (d) => out.push(String(d)));
    const code = await new Promise<number | null>((r) => child.on("exit", r));
    const took = Date.now() - started;
    const log = out.join("");
    assert.ok(posts >= 1, `the endpoint was asked\n${log}`);
    assert.ok(took < 60_000, `the run took ${took} ms; sixteen 15 s timeouts in a row are the unit's whole 240 s\n${log}`);
    assert.notEqual(code, null, "it ended by itself, not by a signal");
    const first = atFirstPost as SweepState | null;
    assert.ok(first, "a post went out");
    assert.ok((first.fullScanAt ?? 0) > 0, "this run's progress was in the state file before the first post");
    assert.deepEqual(first.outbox?.slice(0, 16), sixteen, "and so were the sixteen");
    const end = onDisk();
    assert.deepEqual(end.outbox?.slice(0, 16), sixteen, "all sixteen are still pending");
    assert.equal(end.fullScanAt, first.fullScanAt);
    assert.match(log, /alert\(s\) did not reach the app/);
  });
});
