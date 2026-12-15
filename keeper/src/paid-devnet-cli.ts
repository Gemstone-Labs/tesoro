/** Devnet only. Setup and --small-prize default to an unsigned plan. The two mint subcommands require a keypair. */
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { MINT_SIZE } from "@solana/spl-token";
import { parseArgs } from "node:util";
import { configPda, reservePda, tournamentPda, usdoMintPda } from "../../app/src/lib/chain/core/pdas.ts";
import { decodeConfig } from "../../app/src/lib/chain/core/state.ts";
import { compileTx } from "../../app/src/lib/chain/tx-fit.ts";
import { assertCluster, clusterOf, exitOnUnknownFlag, loadKeypair } from "./cli-args.ts";
import { checkReserve, checkSetupAdmin, coreProgramData, createTestUsdc, devnetSetup, isMint, mintTestUsdc, openFirstTournament, readConfigSettings, rehearsal, sendRehearsal, setSmallPrize, units } from "./paid-devnet.ts";

exitOnUnknownFlag(process.argv.slice(2), {
  bare: ["dry-run", "check-reserve", "send", "create-test-usdc", "no-tournament", "open-tournament"],
  valued: ["rpc", "keypair", "admin", "kyc", "usdc-mint", "mint-test-usdc", "to", "amount", "small-prize"],
}, "Usage: paid-devnet-cli [--dry-run [--admin ADDRESS] [--kyc ADDRESS] [--usdc-mint MINT] [--no-tournament]"
  + " | --send --keypair ADMIN_FILE --kyc ADDRESS --usdc-mint MINT [--no-tournament] | --open-tournament --keypair ADMIN_FILE"
  + " | --small-prize USDO [--keypair ADMIN_FILE] | --check-reserve [--usdc-mint MINT] | --create-test-usdc --keypair FILE | --mint-test-usdc MINT --to WALLET --amount USDC --keypair FILE] [--rpc URL]");
const { values: a } = parseArgs({ options: {
  rpc: { type: "string", default: "https://rpc.magicblock.app/devnet" },
  "dry-run": { type: "boolean" }, "check-reserve": { type: "boolean" }, send: { type: "boolean" },
  keypair: { type: "string" }, admin: { type: "string" }, kyc: { type: "string" },
  "usdc-mint": { type: "string" }, "create-test-usdc": { type: "boolean" },
  "mint-test-usdc": { type: "string" }, to: { type: "string" }, amount: { type: "string" },
  "no-tournament": { type: "boolean" }, "open-tournament": { type: "boolean" }, "small-prize": { type: "string" },
} });
const create = a["create-test-usdc"];
const issue = a["mint-test-usdc"];
const openFirst = a["open-tournament"];
const small = a["small-prize"];
if ([a.send, a["dry-run"], a["check-reserve"], create, issue !== undefined, openFirst, small !== undefined].filter(Boolean).length > 1) throw new Error("Choose exactly one mode");
if (small !== undefined && (a.admin || a.kyc || a["usdc-mint"] || a["no-tournament"])) throw new Error("--small-prize takes USDO and an optional --keypair ADMIN_FILE only");
const smallPrize = small === undefined ? undefined : units(small, 6);
if (openFirst && (!a.keypair || a.admin || a.kyc || a["usdc-mint"] || a["no-tournament"])) throw new Error("--open-tournament requires --keypair FILE only");
if (a.send && (!a.keypair || !a.kyc || !a["usdc-mint"] || a.admin)) throw new Error("--send requires --keypair ADMIN_FILE --kyc ADDRESS --usdc-mint ADDRESS");
if (issue !== undefined && !(issue && a.to && a.amount)) throw new Error("Use --mint-test-usdc MINT --to WALLET --amount USDC");
if (!issue && (a.to || a.amount)) throw new Error("--to and --amount require --mint-test-usdc");
if ((create || issue) && (!a.keypair || a.admin || a.kyc || a["usdc-mint"])) throw new Error("Mint commands require --keypair FILE without setup flags");
if (!create && !issue && !openFirst && !a.send && small === undefined && a.keypair) throw new Error("Dry runs accept --admin <address> only");
const conn = new Connection(a.rpc, "confirmed");
await assertCluster(conn, clusterOf("test"));
async function verify(minContextSlot?: number) {
  const { context, value: [reserve, mint, config] } = await conn.getMultipleAccountsInfoAndContext([reservePda(), usdoMintPda(), configPda()], { minContextSlot });
  if (!config) throw new Error("Missing Config");
  const usdc = decodeConfig(config.data).usdcMint;
  if (a["usdc-mint"] && !usdc.equals(new PublicKey(a["usdc-mint"]))) throw new Error("Wrong Config USDC mint");
  console.log("devnet", context.slot, usdc.toBase58(), checkReserve(reserve, mint, usdc));
}
if (create || issue) {
  const signer = loadKeypair(a.keypair!);
  const admin = signer.publicKey;
  const fresh = create ? Keypair.generate() : undefined;
  const mint = fresh?.publicKey ?? new PublicKey(issue!);
  const ixs = fresh
    ? createTestUsdc(admin, mint, await conn.getMinimumBalanceForRentExemption(MINT_SIZE))
    : mintTestUsdc(admin, mint, new PublicKey(a.to!), units(a.amount!, 6));
  const lifetime = await conn.getLatestBlockhash();
  const tx = compileTx(admin, lifetime.blockhash, ixs, { units: 200_000 });
  tx.sign(fresh ? [signer, fresh] : [signer]);
  console.log("Test USDC mint", mint.toBase58());
  await sendRehearsal(conn, tx, lifetime, fresh ? "create-test-usdc" : `mint ${a.amount} test USDC to ${a.to}`);
} else if (openFirst) {
  const signer = loadKeypair(a.keypair!);
  const [config, first] = await conn.getMultipleAccountsInfo([configPda(), tournamentPda(1n)]);
  if (!config) throw new Error("No Config yet: run setup first");
  if (first || decodeConfig(config.data).latestTournament !== 0n) throw new Error("Tournament 1 is already open");
  const lifetime = await conn.getLatestBlockhash();
  const tx = openFirstTournament(signer.publicKey, lifetime.blockhash);
  tx.sign([signer]);
  console.log("Opening Tournament", tournamentPda(1n).toBase58(), "its hour starts now");
  await sendRehearsal(conn, tx, lifetime, "open-tournament");
} else if (smallPrize !== undefined) {
  const signer = a.keypair ? loadKeypair(a.keypair) : undefined;
  const config = await conn.getAccountInfo(configPda());
  const current = readConfigSettings(config);
  const admin = signer?.publicKey ?? new PublicKey(current.admin);
  const latest = decodeConfig(config!.data).latestTournament;
  const lifetime = await conn.getLatestBlockhash();
  const tx = setSmallPrize(config, admin, smallPrize, lifetime.blockhash);
  console.log(`Small prize ${current.settings.prize_rules.small_prize} -> ${smallPrize} USDO millionths from Tournament ${latest + 1n}; Tournament ${latest} keeps the rules it opened with`);
  if (!signer) {
    const sim = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true });
    console.log("unsigned dry run", sim.value.err ? `fails: ${JSON.stringify(sim.value.err)}` : "simulates cleanly", sim.value.logs?.slice(-2));
  } else {
    tx.sign([signer]);
    const slot = await sendRehearsal(conn, tx, lifetime, `small prize ${small} USDO`);
    const { value } = await conn.getAccountInfoAndContext(configPda(), { minContextSlot: slot });
    console.log("Config small prize", readConfigSettings(value).settings.prize_rules.small_prize);
  }
} else if (a["check-reserve"]) {
  await verify();
} else {
  const signer = a.send ? loadKeypair(a.keypair!) : undefined;
  const admin = signer?.publicKey ?? (a.admin ? new PublicKey(a.admin) : Keypair.generate().publicKey);
  const kyc = a.kyc ? new PublicKey(a.kyc) : Keypair.generate().publicKey;
  const usdc = a["usdc-mint"] ? new PublicKey(a["usdc-mint"]) : Keypair.generate().publicKey;
  const [mint, config, programData] = await conn.getMultipleAccountsInfo([usdc, configPda(), coreProgramData()]);
  if (signer || a.admin) checkSetupAdmin(programData, admin);
  if (a["usdc-mint"] && (!isMint(mint) || mint.data.readUInt32LE(0) !== 1 ||
      ((signer || a.admin) && !mint.data.subarray(4, 36).equals(admin.toBuffer())))) {
    throw new Error("Expected six-decimal test USDC with the deployer as mint authority");
  }
  if (config) throw new Error("Config already exists. Inspect its admin and Tournament before continuing.");
  const lifetime = await conn.getLatestBlockhash();
  const tx = devnetSetup(admin, kyc, lifetime.blockhash, usdc, { tournament: !a["no-tournament"] });
  console.log("devnet", signer ? "send" : "unsigned dry run", tx.serialize().length, "bytes", rehearsal);
  if (!a["usdc-mint"]) console.log("Placeholder USDC address for dry run only");
  console.table(Object.fromEntries(Object.entries({
    admin, kyc, usdc, config: configPda(), reserve: reservePda(), USDO: usdoMintPda(), tournament: tournamentPda(1n),
  }).map(([k, v]) => [k, v.toBase58()])));
  if (signer) {
    tx.sign([signer]);
    const slot = await sendRehearsal(conn, tx, lifetime, "setup");
    await verify(slot);
  }
}
