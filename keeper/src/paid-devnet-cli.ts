/** Devnet rehearsal only. No key file is read and nothing is sent in the default dry run. */
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { parseArgs } from "node:util";
import { configPda, reservePda, tournamentPda, usdoMintPda } from "../../app/src/lib/chain/core/pdas.ts";
import { assertCluster, clusterOf, exitOnUnknownFlag, loadKeypair } from "./cli-args.ts";
import { checkReserve, devnetSetup, isMint, rehearsal, USDC } from "./paid-devnet.ts";

exitOnUnknownFlag(process.argv.slice(2), { bare: ["dry-run", "check-reserve", "send"], valued: ["rpc", "keypair", "admin", "kyc"] },
  "Usage: paid-devnet-cli [--dry-run [--admin ADDRESS] [--kyc ADDRESS] | --check-reserve | --send --keypair ADMIN_FILE --kyc ADDRESS] [--rpc URL]");
const { values: a } = parseArgs({ options: {
  rpc: { type: "string", default: "https://rpc.magicblock.app/devnet" },
  "dry-run": { type: "boolean" }, "check-reserve": { type: "boolean" }, send: { type: "boolean" },
  keypair: { type: "string" }, admin: { type: "string" }, kyc: { type: "string" },
} });
if ([a.send, a["dry-run"], a["check-reserve"]].filter(Boolean).length > 1) throw new Error("Choose exactly one mode");
if (a.send && (!a.keypair || !a.kyc || a.admin)) throw new Error("--send requires --keypair <admin file> and --kyc <test signer address>");
if (!a.send && a.keypair) throw new Error("Dry runs accept --admin <address> only");
const conn = new Connection(a.rpc, "confirmed");
await assertCluster(conn, clusterOf("test"));
async function verify(minContextSlot?: number) {
  const { context, value } = await conn.getMultipleAccountsInfoAndContext([reservePda(), usdoMintPda()], { minContextSlot });
  console.log("devnet", context.slot, checkReserve(value[0], value[1]));
}
if (a["check-reserve"]) {
  await verify();
} else {
  const [mint, config] = await conn.getMultipleAccountsInfo([USDC, configPda()]);
  if (!isMint(mint)) throw new Error("Expected a six-decimal SPL USDC mint on devnet");
  if (config) throw new Error("Config already exists. Inspect its admin and Tournament before continuing.");
  const signer = a.send ? loadKeypair(a.keypair!) : undefined;
  const admin = signer?.publicKey ?? (a.admin ? new PublicKey(a.admin) : Keypair.generate().publicKey);
  const kyc = a.kyc ? new PublicKey(a.kyc) : Keypair.generate().publicKey;
  const lifetime = await conn.getLatestBlockhash();
  const tx = devnetSetup(admin, kyc, lifetime.blockhash);
  console.log("devnet", signer ? "send" : "unsigned dry run", tx.serialize().length, "bytes", rehearsal);
  console.table(Object.fromEntries(Object.entries({
    admin, kyc, USDC, config: configPda(), reserve: reservePda(), USDO: usdoMintPda(), tournament: tournamentPda(1n),
  }).map(([k, v]) => [k, v.toBase58()])));
  if (signer) {
    tx.sign([signer]);
    const signature = await conn.sendTransaction(tx, { preflightCommitment: "confirmed" });
    console.log("setup signature", signature);
    const confirmation = await conn.confirmTransaction({ signature, ...lifetime }, "confirmed");
    if (confirmation.value.err) throw new Error(JSON.stringify(confirmation.value.err));
    await verify(confirmation.context.slot);
  }
}
