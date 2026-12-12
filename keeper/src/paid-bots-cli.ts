/** One devnet action at a time. A Match must finish in the Game before the next round. */
import { parseArgs } from "node:util";
import { join } from "node:path";
import { Connection, Keypair, type TransactionInstruction } from "@solana/web3.js";
import { accountPda } from "../../app/src/lib/chain/core/pdas.ts";
import { readWallet } from "../../app/src/lib/chain/core/state.ts";
import { compileTx } from "../../app/src/lib/chain/tx-fit.ts";
import { assertCluster, clusterOf, exitOnUnknownFlag, loadKeypair } from "./cli-args.ts";
import { BOT_PURCHASES, botCashOut, botPair, botPurchase, botScores, configFor, rounds } from "./paid-bots.ts";

exitOnUnknownFlag(process.argv.slice(2), { bare: ["dry-run", "send"], valued: ["rpc", "keys", "buy", "pair", "cash-out"] },
  "Usage: paid-bots-cli [--dry-run | --send --keys DIR (--buy I | --pair I | --cash-out I)] [--rpc URL]");
const { values: a } = parseArgs({ options: {
  rpc: { type: "string", default: "https://rpc.magicblock.app/devnet" },
  send: { type: "boolean" }, "dry-run": { type: "boolean" }, keys: { type: "string" },
  buy: { type: "string" }, pair: { type: "string" }, "cash-out": { type: "string" },
} });
const actions = [a.buy, a.pair, a["cash-out"]].filter((v): v is string => v !== undefined);
if (!a.send) {
  if (actions.length || a.keys) throw new Error("Offline plan needs no keys or actions");
  const [ana, ben] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
  console.table(rounds.map((r, i) => ({
    ...r, bytes: compileTx(ana, ana.toBase58(), botPair([ana, ben], i), { units: 500_000 }).serialize().length,
  })));
  console.log("Devnet USDC per bot", BOT_PURCHASES, "illustrative TXP with a five-rider finish", botScores());
} else {
  if (a["dry-run"] || !a.keys || actions.length !== 1 || !/^\d+$/.test(actions[0])) throw new Error("Use --keys DIR and exactly one of --buy I, --pair I or --cash-out I");
  const index = Number(actions[0]);
  if (index >= (a.pair !== undefined ? rounds.length : BOT_PURCHASES.length)) throw new Error("Invalid bot or round index");
  const conn = new Connection(a.rpc, "confirmed");
  await assertCluster(conn, clusterOf("test"));
  const bots = BOT_PURCHASES.map((_, i) => loadKeypair(join(a.keys!, `bot-${i}.json`)));
  if (new Set(bots.map(b => b.publicKey.toBase58())).size !== bots.length) throw new Error("Use five distinct test wallets");
  const now = await conn.getBlockTime(await conn.getSlot());
  if (now === null) throw new Error("No cluster clock");
  const signers = a.pair !== undefined ? bots.slice(0, 2) : [bots[index]];
  const wallet = signers[0].publicKey;
  const state = await readWallet(conn, wallet);
  configFor(state);
  let ixs: TransactionInstruction[];
  if (a.pair !== undefined) {
    const other = await readWallet(conn, signers[1].publicKey);
    if (state.tournament?.n !== 1n || now >= state.tournament.end || state.account?.nextMatch !== BigInt(index) ||
        state.account.openMatches || !other.account || other.account.openMatches) throw new Error("Finish the previous round and check Tournament 1 and the opener counter");
    ixs = botPair([wallet, signers[1].publicKey], index);
    console.log("Match", `${accountPda(wallet).toBase58()}-${index}`, rounds[index]);
  } else {
    ixs = a.buy !== undefined ? botPurchase(state, wallet, index, now) : botCashOut(state, wallet);
  }
  const lifetime = await conn.getLatestBlockhash();
  const tx = compileTx(wallet, lifetime.blockhash, ixs, { units: 500_000 });
  tx.sign(signers);
  const signature = await conn.sendTransaction(tx, { preflightCommitment: "confirmed" });
  console.log("devnet", a.pair !== undefined ? "pair" : a.buy !== undefined ? "buy" : "cash-out", index, signature);
  const confirmation = await conn.confirmTransaction({ ...lifetime, signature }, "confirmed");
  if (confirmation.value.err) throw new Error(JSON.stringify(confirmation.value.err));
  console.log("confirmed slot", confirmation.context.slot);
}
