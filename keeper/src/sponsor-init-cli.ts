/** Unsigned simulation by default. --fund SOL alone tops up an existing SponsorState. */
import { parseArgs } from "node:util";
import { Connection, PublicKey } from "@solana/web3.js";
import { sponsorPda } from "../../app/src/lib/chain/core/pdas.ts";
import { readDrawConfig } from "../../app/src/lib/chain/core/tournament-state.ts";
import { compileTx } from "../../app/src/lib/chain/tx-fit.ts";
import { assertCluster, clusterOf, exitOnUnknownFlag, loadKeypair } from "./cli-args.ts";
import { sendRehearsal, units } from "./paid-devnet.ts";
import { checkSponsor, sponsorInstructions } from "./sponsor-init.ts";

exitOnUnknownFlag(process.argv.slice(2), {
  bare: ["send", "dry-run"],
  valued: ["rpc", "keypair", "accounts-cap-sol", "profiles-cap-sol", "relayer", "fund"],
}, "Usage: sponsor-init-cli [--dry-run | --send --keypair ADMIN_FILE] [--relayer ADDRESS --accounts-cap-sol SOL --profiles-cap-sol SOL] [--fund SOL] [--rpc URL]");
const { values: a } = parseArgs({ options: {
  rpc: { type: "string", default: "https://rpc.magicblock.app/devnet" },
  send: { type: "boolean" }, "dry-run": { type: "boolean" }, keypair: { type: "string" },
  "accounts-cap-sol": { type: "string" }, "profiles-cap-sol": { type: "string" },
  relayer: { type: "string" }, fund: { type: "string" },
} });
if (a.send ? a["dry-run"] || !a.keypair : a.keypair) throw new Error("Use --send --keypair ADMIN_FILE or unsigned --dry-run");
const fund = a.fund === undefined ? undefined : units(a.fund, 9);
const init = !fund || [a.relayer, a["accounts-cap-sol"], a["profiles-cap-sol"]].some(v => v !== undefined);
if (init && !(a.relayer && a["accounts-cap-sol"] && a["profiles-cap-sol"])) {
  throw new Error("Use --relayer ADDRESS --accounts-cap-sol 3 --profiles-cap-sol 1 [--fund SOL] or --fund SOL alone");
}
const settings = init ? {
  relayer: new PublicKey(a.relayer!), accounts_cap: units(a["accounts-cap-sol"]!, 9), profiles_cap: units(a["profiles-cap-sol"]!, 9),
} : undefined;
const conn = new Connection(a.rpc, "confirmed");
await assertCluster(conn, clusterOf("test"));
const config = await readDrawConfig(conn);
if (!config) throw new Error("Initialize Config first");
const signer = a.send ? loadKeypair(a.keypair!) : undefined;
if (signer && !signer.publicKey.equals(config.admin)) throw new Error("Expected Config admin");
const sponsor = sponsorPda();
const before = await conn.getAccountInfo(sponsor);
const ixs = sponsorInstructions(config.admin, before, settings, fund);
const lifetime = await conn.getLatestBlockhash();
const tx = compileTx(config.admin, lifetime.blockhash, ixs, { units: 250_000 });
console.log(init ? "init_sponsor" : "fund", sponsor.toBase58(), settings, { fund }, ixs);
if (!signer) {
  const { value } = await conn.simulateTransaction(tx, { sigVerify: false });
  console.log("simulation", value.logs);
  if (value.err) throw new Error(JSON.stringify(value.err));
} else {
  tx.sign([signer]);
  const minContextSlot = await sendRehearsal(conn, tx, lifetime, init ? "init_sponsor" : "fund sponsor");
  const after = await conn.getAccountInfo(sponsor, { minContextSlot });
  console.log("SponsorState", checkSponsor(after, settings));
  const rent = await conn.getMinimumBalanceForRentExemption(after!.data.length);
  if (BigInt(after!.lamports) !== BigInt(before?.lamports ?? rent) + (fund ?? 0n)) throw new Error("Unexpected sponsor balance, inspect before retrying");
  console.log("Available for repayment (lamports)", after!.lamports - rent);
}
