/**
 * Counts tesoro_core's accounts by discriminator and data size, straight from the chain and without decoding them. Run it
 * before and after a core upgrade that changes an account's size: a Match of the old size cannot record a win under the
 * new program.
 *
 * Reads only: one `getProgramAccounts` at `finalized` that returns each account's first bytes and its size, so every
 * count describes the one slot printed. Needs an RPC that answers getProgramAccounts with "space" (the public devnet RPC
 * does; the MagicBlock devnet RPC does not answer it at all). Anything that makes the read unreliable exits 1, like an
 * account that must not be there.
 *
 * A Match or car that is not at the address its own bytes give was left by the core before paid entry: no instruction of
 * this program accepts it, nothing can close it, and it is counted apart ("old generation") without stopping anything.
 *
 *   pnpm --filter @tesoro/keeper exec tsx scripts/account-inventory.ts --rpc <url> [--cluster test|mainnet]
 *   ... --expect-zero MatchState,ManySeatMatch   exits 1 while any is left at its own address, or one has an unexpected size
 *   ... --only-size MatchState=391               exits 1 for a MatchState of any other size (after the upgrade)
 *   ... --expect-unknown <n>                     exits 1 unless exactly n accounts carry no known discriminator (the
 *                                                number an earlier run printed; an equal number is no proof that
 *                                                none closed while another opened)
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { carFieldAt } from "../../app/src/lib/chain/many-seat.ts";
import coreIdl from "../../app/src/lib/chain/idl/tesoro_core.json" with { type: "json" };
import { assertCluster, clusterOf, exitOnUnknownFlag, parseArgs, programId, programOverrides } from "../src/cli-args.ts";
import { atOwnAddress, blockers, enumerate, flagValues, inventory, kindOf, type Kind, type RpcCall } from "../src/inventory.ts";

const USAGE = "usage: account-inventory.ts --rpc <url> [--cluster test|mainnet] [--expect-zero <Kind[,Kind]>] [--only-size <Kind>=<bytes>] [--expect-unknown <n>] [--program tesoro_core=<ID>]";
/** `MatchState::SPACE` before and after the Challenge opponent was added. */
const SIZES: Record<string, number[]> = { MatchState: [358, 391] };

const argv = process.argv.slice(2);
exitOnUnknownFlag(argv, { bare: [], valued: ["rpc", "cluster", "expect-zero", "only-size", "expect-unknown", "program"] }, USAGE);
const a = parseArgs(argv);
// A check flag left without its value would silently check nothing: refuse it.
const given = Object.fromEntries(["rpc", "cluster", "expect-zero", "only-size", "expect-unknown", "program"].map((n) => [n, flagValues(argv, n)]));
const cluster = clusterOf(a.value("cluster") ?? "test");
const conn = new Connection(a.need("rpc"), "finalized");
await assertCluster(conn, cluster);
const core = programId("tesoro_core", programOverrides(a.values("program")));

for (const spec of given["only-size"]) {
  const [name, bytes] = spec.split("=");
  if (!name || !/^\d+$/.test(bytes ?? "")) throw new Error(`--only-size takes <Kind>=<bytes>, not ${spec}`);
  SIZES[name] = [Number(bytes)];
}
const unknownArg = given["expect-unknown"][0];
if (unknownArg !== undefined && !/^\d+$/.test(unknownArg)) throw new Error(`--expect-unknown takes a count, not ${unknownArg}`);

/** `["v2", "match", opener Account, n]` under the program being counted: where a Match or a car of this core lives. */
const matchAt = (head: Buffer, openerAt: number, nAt: number) =>
  head.length < nAt + 8 ? null : PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("match"), head.subarray(openerAt, openerAt + 32), head.subarray(nAt, nAt + 8)], core)[0].toBase58();
/** MatchState: discriminator, bump, rules version, then the opener and its counter. A car: its `opener` and `n` fields. */
const ADDRESS: Record<string, (head: Buffer) => string | null> = {
  MatchState: (head) => matchAt(head, 11, 43),
  ManySeatMatch: (head) => matchAt(head, carFieldAt("opener"), carFieldAt("n")),
};
const HEAD_LEN = carFieldAt("n") + 8;
const kinds: Kind[] = (coreIdl.accounts as { name: string; discriminator: number[] }[]).map((k) => ({ name: k.name, discriminator: Buffer.from(k.discriminator), sizes: SIZES[k.name] ?? [], addressOf: ADDRESS[k.name] }));
for (const name of Object.keys(SIZES)) if (!kinds.some((k) => k.name === name)) throw new Error(`${name} is not a kind of account in the IDL`);
const rpc = a.need("rpc");
const call: RpcCall = async (method, params) => {
  const res = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  const json = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (json.error) throw new Error(`${method}: ${json.error.message}`);
  return json.result;
};

const { slot, rows } = await enumerate(call, core.toBase58(), HEAD_LEN).catch((e) => {
  console.error(`STOP: the accounts could not be read as one consistent list: ${String((e as Error).message ?? e)}`);
  process.exit(1);
});
const inv = inventory(kinds, rows);
console.log(`tesoro_core ${core.toBase58()} on ${cluster.solana.label}: ${rows.length} accounts, all read in one request at finalized slot ${slot}`);
/** "3 at 420 B, 2 at 300 B" for a set of rows, largest group first. */
const sizesOf = (set: typeof rows) => {
  const by = new Map<number, number>();
  for (const r of set) by.set(r.size, (by.get(r.size) ?? 0) + 1);
  return [...by].sort((x, y) => y[1] - x[1]).map(([size, n]) => `${n} at ${size} B`).join(", ");
};
const known = new Set(kinds.map((k) => k.discriminator.toString("hex")));
const hexOf = (x: (typeof rows)[number]) => x.head.subarray(0, 8).toString("hex");
for (const [i, r] of inv.rows.entries()) {
  const all = rows.filter((x) => kindOf(x, kinds[i]));
  const mine = all.filter((x) => atOwnAddress(x, kinds[i]));
  const expected = kinds[i].sizes;
  const other = mine.filter((x) => !expected.includes(x.size));
  const sizes = !mine.length ? "" : expected.length ? `  (${r.bySize.map((s) => `${s.count} at ${s.size} B`).join(", ")}${other.length ? `; unexpected: ${sizesOf(other)}` : ""})` : `  (${sizesOf(mine)})`;
  const old = r.oldGeneration ? `  + ${r.oldGeneration} old generation, not at their own address (${sizesOf(all.filter((x) => !mine.includes(x)))})` : "";
  console.log(`  ${r.name.padEnd(18)} ${String(r.total).padStart(6)}${sizes}${old}`);
}
const unknown = rows.filter((x) => !known.has(hexOf(x)));
console.log(`  ${"no known kind".padEnd(18)} ${String(inv.unknown).padStart(6)}`);
const groups = new Map<string, typeof rows>();
for (const x of unknown) groups.set(hexOf(x), [...(groups.get(hexOf(x)) ?? []), x]);
for (const [hex, set] of [...groups].sort((x, y) => y[1].length - x[1].length)) console.log(`    ${hex || "(empty)"}  ${String(set.length).padStart(6)}  (${sizesOf(set)})`);

const stop = blockers(inv, given["expect-zero"].flatMap((v) => v.split(",")).filter(Boolean), { unknown: unknownArg === undefined ? undefined : Number(unknownArg) });
for (const line of stop) console.error(`STOP: ${line}`);
process.exit(stop.length ? 1 : 0);
