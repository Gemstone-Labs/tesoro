/**
 * Do the deployed programs still execute? Read-only: it only simulates (`simulateTransaction`, no signature check) and
 * reads accounts; it holds no funded key and sends nothing.
 *
 *   base layer   tesoro_core `refresh_listing` for Railcar
 *   rollup       Railcar `skip_car` on every delegated Table, on the rollup its delegation record names. It names no
 *                real Match, so Railcar reads the Table and refuses; `signal` would not do, the private rollup hides
 *                the logs of a transaction that touches a Table's vault
 *
 * A simulation counts as EXECUTED when our program logged its instruction name and used compute units, whether it then
 * succeeded or refused with one of its own errors. No log from our program (the loader refused the file, the program is
 * not deployed) or a run the VM aborted counts as NOT EXECUTED. Exit 0 only when both programs executed.
 *
 * What a pass establishes, and what it does not. It establishes two things that are observed SEPARATELY: (1) the
 * executable each layer SERVES for the program (account bytes) is the expected build, and (2) a simulation of the
 * program on that layer ran the program's own code. It does NOT establish that the validator executed the served bytes:
 * a validator that served new bytes but executed an older cached copy would pass both. Which build ran is settled only
 * by a behaviour the two builds differ on (the runbook's B10 car-21 reconciliation). A simulation alone cannot tell
 * the builds apart (an old Railcar refuses the dummy Match exactly like the new one).
 *
 * `--expect-sha <program>=<sha256>:<length>` (repeatable; tesoro_core, railcar) reads each executable as the layer
 * serves it and requires the first <length> ELF bytes to hash to <sha256>: the base layer's ProgramData and, for every
 * rollup a delegated Table names, the program account that rollup holds (a LoaderV4 account). A copy that still
 * differs, or cannot be read, is re-read until that program's own deadline (`--wait-secs`, default 120, every 5 s,
 * restarted for each program and layer; a HARD limit: no read starts after it, the last sleep is cut to it and an
 * outstanding read is abandoned at it) before it counts as stale and fails; a transport error is retried inside the
 * deadline like a mismatch.
 *
 * `--expect-sbpf <program>=<n>` (repeatable; a bare `--expect-sbpf <n>` means both) requires that program's served file
 * to be that SBPF version, and needs the program's `--expect-sha`. For Railcar it also requires a proven Table that was
 * delegated BEFORE Railcar's last deployment (the delegation-age rule: only where Railcar was upgraded). A program with
 * no `--expect-sbpf` has no version requirement (the untouched SBPFv0 baseline).
 *
 *   pnpm --filter @tesoro/keeper exec tsx scripts/program-canary.ts [--expect-sbpf [<tesoro_core|railcar>=]3]... [--expect-sha railcar=<sha>:<len>]... [--wait-secs 120] [--rpc <url>] [--cluster test|mainnet]
 */
import { getAuthToken, DELEGATION_PROGRAM_ID } from "@magicblock-labs/ephemeral-rollups-sdk";
import { createHash } from "node:crypto";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import nacl from "tweetnacl";
import { configPda as railcarConfigPda, decodeConfig, decodeTable, RAILCAR_PROGRAM_ID, skipCarIx, tablePda } from "../../app/src/games/railcar/chain.ts";
import { CORE_ID, gameRecordPda } from "../../app/src/lib/chain/core/pdas.ts";
import { refreshListingIx } from "../src/core-ix.ts";
import { assertCluster, clusterOf, exitOnUnknownFlag, parseArgs } from "../src/cli-args.ts";
import { BPF_LOADER_UPGRADEABLE, programDataOf } from "../src/kit.ts";

const USAGE = "usage: program-canary.ts [--expect-sbpf [<tesoro_core|railcar>=]<n>]... [--expect-sha <tesoro_core|railcar>=<sha256>:<length>]... [--wait-secs <n>] [--rpc <url>] [--cluster test|mainnet]";
const argv = process.argv.slice(2);
for (const [i, t] of argv.entries()) {
  if (["--expect-sbpf", "--expect-sha", "--wait-secs", "--rpc", "--cluster"].includes(t) && (i + 1 >= argv.length || argv[i + 1].startsWith("--"))) {
    console.error(`${t} needs a value\n${USAGE}`);
    process.exit(2);
  }
}
exitOnUnknownFlag(argv, { bare: [], valued: ["expect-sbpf", "expect-sha", "wait-secs", "rpc", "cluster"] }, USAGE);
const a = parseArgs(argv);
const cluster = clusterOf(a.value("cluster") ?? "test");
const expectSbpf = new Map<string, number>();
for (const kv of a.values("expect-sbpf")) {
  const m = kv.match(/^(?:(tesoro_core|railcar)=)?([0-9]+)$/);
  if (!m) {
    console.error(`--expect-sbpf ${kv}: expected [<tesoro_core|railcar>=]<n>\n${USAGE}`);
    process.exit(2);
  }
  for (const name of m[1] ? [m[1]] : ["tesoro_core", "railcar"]) {
    if (expectSbpf.has(name)) {
      console.error(`--expect-sbpf names ${name} twice\n${USAGE}`);
      process.exit(2);
    }
    expectSbpf.set(name, Number(m[2]));
  }
}
const expectedShas = new Map<string, { sha: string; length: number }>();
for (const kv of a.values("expect-sha")) {
  const m = kv.match(/^(tesoro_core|railcar)=([0-9a-f]{64}):([1-9][0-9]*)$/);
  if (!m || expectedShas.has(m[1])) {
    console.error(`--expect-sha ${kv}: expected <tesoro_core|railcar>=<64 hex>:<length>, each name once\n${USAGE}`);
    process.exit(2);
  }
  expectedShas.set(m[1], { sha: m[2], length: Number(m[3]) });
}
for (const name of expectSbpf.keys()) {
  if (!expectedShas.has(name)) {
    console.error(`--expect-sbpf for ${name} needs --expect-sha ${name}=<sha256>:<length>: a version alone does not say which build is served\n${USAGE}`);
    process.exit(2);
  }
}
const waitSecs = a.value("wait-secs") === undefined ? 120 : Number(a.value("wait-secs"));
if (!Number.isFinite(waitSecs) || waitSecs < 0) {
  console.error(`--wait-secs must be a number of seconds\n${USAGE}`);
  process.exit(2);
}
const base = new Connection(a.value("rpc") ?? cluster.solana.defaultRpc!, "confirmed");
await assertCluster(base, cluster);

const CORE = new PublicKey(CORE_ID);
let failed = false;
const fail = (line: string) => {
  failed = true;
  console.log(`  FAIL: ${line}`);
};

/** The deployed file of an upgradeable program: the slot of its last deployment and its SBPF version (the ELF's e_flags). */
async function deployed(name: string, program: PublicKey): Promise<{ slot: bigint; sbpf: number }> {
  const info = await base.getAccountInfo(programDataOf(program), { dataSlice: { offset: 0, length: 45 + 0x34 } });
  if (!info) throw new Error(`${name} has no ProgramData account on the base layer`);
  const v = { slot: info.data.readBigUInt64LE(4), sbpf: info.data.readUInt32LE(45 + 0x30) };
  console.log(`${name} ${program.toBase58()}: deployed at slot ${v.slot}, SBPFv${v.sbpf}`);
  const want = expectSbpf.get(name);
  if (want !== undefined && v.sbpf !== want) fail(`${name} is SBPFv${v.sbpf}, expected SBPFv${want}: the expected deployment is not on chain`);
  return v;
}

const LOADER_V4 = "LoaderV411111111111111111111111111111111111";
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

/**
 * The first `length` ELF bytes of `program` as `conn` serves them. The base layer holds a Program account that points at
 * ProgramData (ELF after its 45-byte header); a rollup holds the program itself as a LoaderV4 account (ELF from byte 0,
 * or after a 48-byte header). Null when the layer serves no such executable.
 */
async function servedElf(conn: Connection, program: PublicKey, length: number): Promise<{ sha: string; sbpf: number; loader: string } | null> {
  const info = await conn.getAccountInfo(program);
  if (!info) return null;
  let data: Buffer;
  let offset: number;
  const loader = info.owner.toBase58();
  if (info.owner.equals(BPF_LOADER_UPGRADEABLE)) {
    if (info.data.length !== 36 || !new PublicKey(info.data.subarray(4, 36)).equals(programDataOf(program))) return null;
    const pd = await conn.getAccountInfo(programDataOf(program));
    if (!pd) return null;
    data = pd.data;
    offset = 45;
  } else if (loader === LOADER_V4) {
    data = info.data;
    offset = data.subarray(0, 4).equals(ELF_MAGIC) ? 0 : 48;
  } else return null;
  if (data.length < offset + length || !data.subarray(offset, offset + 4).equals(ELF_MAGIC)) return null;
  const elf = data.subarray(offset, offset + length);
  return { sha: createHash("sha256").update(elf).digest("hex"), sbpf: elf.readUInt32LE(0x30), loader };
}

/** Rejects when `p` does not settle within `ms`. */
function bounded<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`read timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/** Requires every expected executable on `conn`. Each program gets its own deadline; a stale copy or a transport error is re-read until it. True only when each one matches. */
async function identityOn(where: string, conn: Connection): Promise<boolean> {
  let all = true;
  for (const [name, want] of expectedShas) {
    const program = name === "railcar" ? RAILCAR_PROGRAM_ID : CORE;
    const sbpf = expectSbpf.get(name);
    const deadline = Date.now() + waitSecs * 1000;
    let seen: Awaited<ReturnType<typeof servedElf>> = null;
    let error = "";
    for (let attempt = 0; ; attempt++) {
      const remaining = deadline - Date.now();
      if (attempt > 0 && remaining <= 0) break; // the deadline is hard: no read starts after it
      try {
        // an outstanding read is bounded by the time left (the first read always gets a 20 s transport allowance)
        seen = await bounded(servedElf(conn, program, want.length), attempt === 0 ? Math.max(remaining, 20_000) : Math.max(remaining, 1));
        error = "";
      } catch (e) {
        seen = null;
        error = e instanceof Error ? e.message : String(e);
      }
      if (seen?.sha === want.sha && (sbpf === undefined || seen.sbpf === sbpf)) break;
      const nap = Math.min(5000, deadline - Date.now());
      if (nap <= 0) break;
      await new Promise((r) => setTimeout(r, nap));
    }
    const ok = seen !== null && seen.sha === want.sha && (sbpf === undefined || seen.sbpf === sbpf);
    console.log(`  ${where}: ${name} served executable ${ok ? "MATCHES" : "DIFFERS"} (served ${seen ? `sha ${seen.sha}, SBPFv${seen.sbpf}, loader ${seen.loader}` : `nothing readable${error ? `: ${error}` : ""}`}; expected sha ${want.sha} over ${want.length} bytes${sbpf === undefined ? "" : `, SBPFv${sbpf}`})`);
    if (!ok) all = false;
  }
  return all;
}

/** Simulates one instruction of `program` and says whether the program's own code ran. */
async function executes(where: string, conn: Connection, payer: PublicKey, program: PublicKey, ix: TransactionInstruction): Promise<boolean> {
  const message = new TransactionMessage({ payerKey: payer, recentBlockhash: PublicKey.default.toBase58(), instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ix] }).compileToV0Message();
  const { value } = await conn.simulateTransaction(new VersionedTransaction(message), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  const logs = value.logs ?? [];
  const id = program.toBase58();
  const start = logs.indexOf(`Program ${id} invoke [1]`);
  const instruction = start >= 0 && logs[start + 1]?.startsWith("Program log: Instruction: ") ? logs[start + 1].slice("Program log: Instruction: ".length) : null;
  const used = Number(logs.map((l) => l.match(new RegExp(`^Program ${id} consumed (\\d+) of`))?.[1]).findLast((n) => n !== undefined) ?? 0);
  const err = JSON.stringify(value.err);
  const aborted = err.includes("ProgramFailedToComplete") || logs.some((l) => /ELF error|not deployed|failed to complete|Access violation/i.test(l));
  const ok = instruction !== null && used > 0 && !aborted;
  console.log(`  ${where}: ${ok ? "EXECUTED" : "NOT EXECUTED"} (instruction ${instruction ?? "none logged"}, ${used} CU, result ${value.err ? err : "ok"})`);
  const own = logs.filter((l) => l.startsWith("Program log: AnchorError") || l.startsWith("Program log: Error"));
  for (const l of ok ? own.slice(0, 1) : logs.slice(0, 12)) console.log(`    ${l}`);
  return ok;
}

await deployed("tesoro_core", CORE);
const railcar = await deployed("railcar", RAILCAR_PROGRAM_ID);

const cfgInfo = await base.getAccountInfo(railcarConfigPda());
if (!cfgInfo) throw new Error("Railcar has no config on the base layer");
const cfg = decodeConfig(cfgInfo.data);
// Simulation needs a fee payer that exists; Railcar's operator is a funded account, and nothing is signed or sent.
const payer = cfg.operator;

console.log("\nBase layer: tesoro_core refresh_listing (Railcar's listing)");
if (!(await executes("base layer", base, payer, CORE, refreshListingIx({ gameRecord: gameRecordPda(RAILCAR_PROGRAM_ID), game: RAILCAR_PROGRAM_ID })))) fail("tesoro_core did not execute on the base layer");
if (expectedShas.size > 0) {
  console.log("\nExecutable identity on the base layer");
  if (!(await identityOn("base layer", base))) fail("a deployed executable on the base layer is not the expected build");
}

console.log(`\nRollup: Railcar skip_car on its delegated Tables (${cfg.tables} Tables)`);
const rollups: Record<string, string> = { [cluster.magicblock.teeValidator]: cluster.magicblock.teeRpc };
const visitor = Keypair.generate(); // the private rollup wants a signed-in reader; this key holds nothing
const connections = new Map<string, Connection>();
async function rollup(validator: string): Promise<Connection | null> {
  const url = rollups[validator];
  if (!url) return null;
  if (!connections.has(url)) {
    const { token } = await getAuthToken(url, visitor.publicKey, async (m: Uint8Array) => nacl.sign.detached(m, visitor.secretKey));
    connections.set(url, new Connection(`${url}?token=${token}`, "confirmed"));
  }
  return connections.get(url)!;
}

let proven = 0;
const identity = new Map<string, boolean>();
for (let i = 0; i < cfg.tables; i++) {
  const table = tablePda(i);
  const [info, record] = await base.getMultipleAccountsInfo([table, PublicKey.findProgramAddressSync([Buffer.from("delegation"), table.toBuffer()], DELEGATION_PROGRAM_ID)[0]]);
  if (!info || !record || !info.owner.equals(DELEGATION_PROGRAM_ID)) {
    console.log(`  Table ${i}: not delegated, skipped`);
    continue;
  }
  // Delegation record: 8-byte tag, the validator it is delegated to, the owner program, the slot it was delegated at.
  const validator = new PublicKey(record.data.subarray(8, 40)).toBase58();
  const since = record.data.readBigUInt64LE(72);
  const before = since < railcar.slot;
  const conn = await rollup(validator);
  if (!conn) {
    fail(`Table ${i} is delegated to ${validator}, a validator this cluster's settings do not name`);
    continue;
  }
  const live = await conn.getAccountInfo(table);
  if (!live) {
    fail(`Table ${i} is unreadable on ${rollups[validator]}`);
    continue;
  }
  if (expectedShas.size > 0) {
    if (!identity.has(rollups[validator])) {
      console.log(`\nExecutable identity on ${rollups[validator]}`);
      const same = await identityOn(rollups[validator], conn);
      identity.set(rollups[validator], same);
      if (!same) fail(`the rollup ${rollups[validator]} does not serve the expected executable(s) after ${waitSecs} s`);
    }
    if (!identity.get(rollups[validator])) continue;
  }
  const { nextCar } = decodeTable(live.data);
  const ok = await executes(`Table ${i} (delegated at slot ${since}, ${before ? "before" : "after"} Railcar's deployment, on ${rollups[validator]})`, conn, payer, RAILCAR_PROGRAM_ID, skipCarIx(payer, i, nextCar, PublicKey.default));
  if (!ok) fail(`Railcar did not execute on Table ${i}`);
  else if (before || !expectSbpf.has("railcar")) proven++;
}
if (proven === 0) fail(!expectSbpf.has("railcar") ? "no delegated Railcar Table executed" : "no Railcar Table delegated before Railcar's last deployment executed");

console.log(failed ? "\nCANARY FAILED" : `\nCANARY OK: tesoro_core executes on the base layer, Railcar executes on ${proven} delegated Table(s)`);
process.exit(failed ? 1 : 0);
