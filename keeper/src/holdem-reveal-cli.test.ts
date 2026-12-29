import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Keypair } from "@solana/web3.js";
import { CLUSTERS } from "../../app/src/lib/cluster-settings.ts";
import { configSource, type RevealState } from "./holdem-reveal.ts";
import { REVEAL_UNIT } from "./holdem-reveal-main.ts";
import { inUnit } from "./unit.ts";

const cli = fileURLToPath(new URL("./holdem-reveal-cli.ts", import.meta.url));
/** The run the unit's process makes after the CLI's check. */
const unitRun = fileURLToPath(new URL("../fixtures/reveal-run.ts", import.meta.url));

/** A rollup that logs anyone in and holds no tables. */
function fakeRollup() {
  const seen = { logins: 0, reads: 0 };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url!.startsWith("/auth/challenge")) return res.end(JSON.stringify({ challenge: "sign this" }));
      if (req.url!.startsWith("/auth/login")) return (seen.logins++, res.end(JSON.stringify({ token: "session-token-1", expiresAt: Date.now() + 30 * 24 * 3600_000 })));
      const call = JSON.parse(body);
      seen.reads++;
      res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: { context: { slot: 7 }, value: (call.params[0] as unknown[]).map(() => null) } }));
    });
  });
  return { server, seen };
}
const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

/** Runs the real CLI as its own process, as the timer does, against the fake rollup and a base RPC that is down. */
function run(args: string[], dir: string, rollupPort: number, key = Keypair.generate(), entry = cli) {
  const child = spawn(process.execPath, ["--import", "tsx", entry, ...args], {
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      KEEPER_STATE_DIR: dir,
      KEEPER_RPC: BASE,
      KEEPER_GPA_RPC: BASE,
      KEEPER_SECRET_KEY: JSON.stringify(Array.from(key.secretKey)),
      MAGICBLOCK_TEE_RPC: `http://127.0.0.1:${rollupPort}`,
      MAGICBLOCK_TEE_WS: `ws://127.0.0.1:${rollupPort}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  return new Promise<{ code: number | null; out: string }>((resolve) => child.on("exit", (code) => resolve({ code, out })));
}
/** Nothing listens here: the base layer is down for the whole test. */
const BASE = "http://127.0.0.1:9";
/** A state folder whose job state remembers the TableConfig, read 90 s ago from this cluster and RPC. */
function stateFolder() {
  const dir = mkdtempSync(join(tmpdir(), "reveal-cli-"));
  const state: RevealState = { owed: {}, config: { generation: 3, maxTables: 4, at: Math.floor(Date.now() / 1000) - 90, source: configSource(CLUSTERS.test.solana.genesisHash, BASE) } };
  writeFileSync(join(dir, "holdem-reveal.json"), JSON.stringify(state));
  return dir;
}

describe("the Hold'em reveal CLI as a process", () => {
  const rollup = fakeRollup();
  let port = 0;
  before(async () => void (port = await listen(rollup.server)));
  after(() => rollup.server.close());

  it("a dry run logs in, reads the tables and writes nothing: no session file, no lock, the state untouched", async () => {
    const dir = stateFolder();
    const before = readFileSync(join(dir, "holdem-reveal.json"), "utf8");
    const logins = rollup.seen.logins;
    const r = await run(["--dry-run"], dir, port);
    assert.equal(r.code, 0, r.out);
    assert.equal(rollup.seen.logins, logins + 1, "it did log in, so the session had something to save");
    assert.deepEqual(readdirSync(dir), ["holdem-reveal.json"]);
    assert.equal(readFileSync(join(dir, "holdem-reveal.json"), "utf8"), before);
    // 90 s old when written, plus however long the process took to start.
    const age = Number(/generation 3, TableConfig remembered, read (\d+)s ago/.exec(r.out)?.[1]);
    assert.ok(age >= 90 && age < 90 + 120, r.out);
    assert.match(r.out, /read 4 address\(es\), 4 empty, 0 unreadable/);
    assert.doesNotMatch(r.out, /session-token-1/);
  });

  it("a real run started outside its systemd unit is refused: it names the command to use, asks the rollup nothing and writes nothing", async () => {
    const dir = stateFolder();
    const before = readFileSync(join(dir, "holdem-reveal.json"), "utf8");
    const seen = { ...rollup.seen };
    const r = await run([], dir, port);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /systemctl --user start tesoro-holdem-reveal\.service/);
    assert.match(r.out, /--dry-run/);
    assert.deepEqual(rollup.seen, seen);
    assert.deepEqual(readdirSync(dir), ["holdem-reveal.json"]);
    assert.equal(readFileSync(join(dir, "holdem-reveal.json"), "utf8"), before);
  });

  it("knows its unit by the process's control group, and the unit file carries that name", () => {
    assert.equal(inUnit("0::/user.slice/user-1000.slice/user@1000.service/app.slice/tesoro-holdem-reveal.service\n", REVEAL_UNIT), true);
    // a terminal, another keeper unit, and a unit whose name only ends the same
    assert.equal(inUnit("0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-foot.scope\n", REVEAL_UNIT), false);
    assert.equal(inUnit("0::/user.slice/user-1000.slice/user@1000.service/app.slice/tesoro-safety-sweep.service\n", REVEAL_UNIT), false);
    assert.equal(inUnit("0::/user.slice/x-tesoro-holdem-reveal.service\n", REVEAL_UNIT), false);
    assert.equal(inUnit("", REVEAL_UNIT), false);
    assert.equal(REVEAL_UNIT, "tesoro-holdem-reveal.service");
    assert.match(readFileSync(new URL("../deploy/tesoro-holdem-reveal.timer", import.meta.url), "utf8"), new RegExp(`^Unit=${REVEAL_UNIT.replace(".", "\\.")}$`, "m"));
  });

  it("a real run keeps its session for the next one (one login for two runs) and saves its state", async () => {
    const dir = stateFolder();
    const logins = rollup.seen.logins;
    const key = Keypair.generate();
    const first = await run([], dir, port, key, unitRun);
    const second = await run([], dir, port, key, unitRun);
    // and a dry run after them reuses that session without logging in
    const dry = await run(["--dry-run"], dir, port, key);
    assert.equal(dry.code, 0, dry.out);
    assert.deepEqual([first.code, second.code], [0, 0], first.out + second.out);
    assert.equal(rollup.seen.logins, logins + 1);
    assert.deepEqual(readdirSync(dir).sort(), ["holdem-reveal.json", "tee-session.json"]);
    assert.equal(statSync(join(dir, "tee-session.json")).mode & 0o777, 0o600);
    assert.doesNotMatch(first.out + second.out, /session-token-1/, "the token is never printed");
  });
});
