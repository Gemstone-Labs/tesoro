// Creates, extends or checks the address lookup table the sponsor server compiles with (TESORO_SPONSOR_LOOKUP_TABLES, the
// first one listed). Public finalize of the table Games and Railcar needs these addresses together in one table
// (sponsor-lookup-table-plan.mjs; finalize-size.test.ts and games/railcar/finish-size.test.ts).
//   node scripts/sponsor-lookup-table.mjs plan   <operator> [relayer] [--railcar-tables N]   print the addresses, send nothing (N defaults to 2)
//   node scripts/sponsor-lookup-table.mjs check  <table> [operator]                          read-only: what the table lacks; exit 1 if anything
//   node scripts/sponsor-lookup-table.mjs create <keyfile.json> <operator> [relayer]         create a table with them (orchestrator step)
//   node scripts/sponsor-lookup-table.mjs extend <keyfile.json> <table> <operator> [relayer] add the ones it lacks
// check, create and extend read Railcar's Table count from its config, and check reads each Game's operator. Devnet unless
// SOLANA_RPC says otherwise. The keyfile pays and is the table's authority.
import { readFileSync } from "node:fs";
import { AddressLookupTableAccount, AddressLookupTableProgram, Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { GAMES, RAILCAR, extendBatches, sponsorTableAddresses } from "./sponsor-lookup-table-plan.mjs";

const RPC = process.env.SOLANA_RPC ?? "https://rpc.magicblock.app/devnet";
const key = (path) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
const argv = process.argv.slice(2);
const flag = argv.indexOf("--railcar-tables");
const railcarTablesArg = flag >= 0 ? Number(argv.splice(flag, 2)[1]) : 2;
if (!Number.isInteger(railcarTablesArg) || railcarTablesArg < 1) throw new Error("--railcar-tables takes a whole number of Tables, 1 or more");
const [mode, ...args] = argv;
const conn = new Connection(RPC, "confirmed");
const pda = (program, seed) => PublicKey.findProgramAddressSync([Buffer.from(seed)], program)[0];
// TableConfig and RailcarConfig both start: discriminator (8), bump (1), operator (32); RailcarConfig then has tables (u16).
const operatorOf = (data) => new PublicKey(data.subarray(9, 41)).toBase58();

/** The tables, every Game's operator and Railcar's Table count, read at one slot. */
async function readLive(tables) {
  const configs = Object.values(GAMES).map(([program, seed]) => pda(program, seed));
  const { context, value } = await conn.getMultipleAccountsInfoAndContext([...tables, ...configs, pda(RAILCAR, "config")]);
  const railcar = value.at(-1);
  if (!railcar) throw new Error("Railcar is not set up on this network");
  const operators = Object.keys(GAMES).map((game, i) => {
    if (!value[tables.length + i]) throw new Error(`${game} has no TableConfig on this network`);
    return [game, operatorOf(value[tables.length + i].data)];
  });
  const lookups = tables.map((t, i) => (value[i] ? new AddressLookupTableAccount({ key: t, state: AddressLookupTableAccount.deserialize(value[i].data) }) : null));
  return { slot: context.slot, lookups, operators, railcarTables: railcar.data.readUInt16LE(41) };
}

async function send(payer, ...ixs) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  tx.sign(payer);
  const sig = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction(sig, "confirmed");
  return sig;
}

async function extendWith(payer, table, addresses) {
  for (const batch of extendBatches(addresses)) {
    const ix = AddressLookupTableProgram.extendLookupTable({ lookupTable: table, authority: payer.publicKey, payer: payer.publicKey, addresses: batch });
    console.log("extend", batch.map((a) => a.toBase58()).join(" "), await send(payer, ix));
  }
}

const relayerOf = (s) => (s ? new PublicKey(s) : undefined);

if (mode === "plan") {
  for (const a of sponsorTableAddresses({ operator: new PublicKey(args[0]), relayer: relayerOf(args[1]), railcarTables: railcarTablesArg })) console.log(a.toBase58());
} else if (mode === "check") {
  const table = new PublicKey(args[0]);
  const live = await readLive([table]);
  const [lookup] = live.lookups;
  console.log(`slot ${live.slot}`);
  for (const [game, op] of live.operators) console.log(`${game} operator ${op}`);
  console.log(`Railcar Tables ${live.railcarTables}`);
  if (!lookup) throw new Error(`no lookup table at ${table.toBase58()}`);
  const { addresses, authority } = lookup.state;
  console.log(`table ${table.toBase58()}: ${addresses.length} addresses, authority ${authority?.toBase58() ?? "none"}, ${lookup.isActive() ? "active" : "deactivated"}`);
  const operators = new Set(args[1] ? [args[1]] : live.operators.map(([, op]) => op));
  const inTable = new Set(addresses.map((a) => a.toBase58()));
  const needed = [...new Map([...operators].flatMap((op) => sponsorTableAddresses({ operator: new PublicKey(op), railcarTables: live.railcarTables })).map((a) => [a.toBase58(), a])).values()];
  const missing = needed.filter((a) => !inTable.has(a.toBase58()));
  console.log(`needs ${needed.length}, lacks ${missing.length}${missing.length ? ":" : ""}`);
  for (const a of missing) console.log(`  ${a.toBase58()}`);
  if (missing.length || !lookup.isActive()) process.exit(1);
} else if (mode === "create") {
  const payer = key(args[0]);
  const { railcarTables } = await readLive([]);
  const [ix, table] = AddressLookupTableProgram.createLookupTable({ authority: payer.publicKey, payer: payer.publicKey, recentSlot: await conn.getSlot("finalized") });
  console.log("create", table.toBase58(), await send(payer, ix));
  await extendWith(payer, table, sponsorTableAddresses({ operator: new PublicKey(args[1]), relayer: relayerOf(args[2]), railcarTables }));
  console.log(`set TESORO_SPONSOR_LOOKUP_TABLES to start with ${table.toBase58()}`);
} else if (mode === "extend") {
  const payer = key(args[0]);
  const table = new PublicKey(args[1]);
  const live = await readLive([table]);
  const [lookup] = live.lookups;
  if (!lookup) throw new Error(`no lookup table at ${table.toBase58()}`);
  const inTable = new Set(lookup.state.addresses.map((a) => a.toBase58()));
  const missing = sponsorTableAddresses({ operator: new PublicKey(args[2]), relayer: relayerOf(args[3]), railcarTables: live.railcarTables }).filter((a) => !inTable.has(a.toBase58()));
  if (!missing.length) console.log("nothing to add");
  else await extendWith(payer, table, missing);
} else {
  console.error("usage: plan | check | create | extend (see the header)");
  process.exit(1);
}
