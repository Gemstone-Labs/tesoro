/** One devnet action at a time. A Match must finish in the Game before the next round. */
import { parseArgs } from "node:util";
import { join } from "node:path";
import { Connection, Keypair, type TransactionInstruction } from "@solana/web3.js";
import { accountPda } from "../../app/src/lib/chain/core/pdas.ts";
import { readWallet } from "../../app/src/lib/chain/core/state.ts";
import { compileTx } from "../../app/src/lib/chain/tx-fit.ts";
import { assertCluster, clusterOf, exitOnUnknownFlag, loadKeypair } from "./cli-args.ts";
import { sendRehearsal } from "./paid-devnet.ts";
import { checkPairCapacity, botRun, requireOpen, tournamentNumber, BOT_PURCHASES, botCashOut, botPair, botPurchase, botScores, configFor, rounds } from "./paid-bots.ts";

exitOnUnknownFlag(process.argv.slice(2), { bare: ["dry-run", "send"], valued: ["tournament", "rpc", "keys", "buy", "pair", "cash-out"] },
  "Usage: paid-bots-cli [--dry-run | --send --keys DIR (--buy I | --pair I | --cash-out I)] [--tournament N] [--rpc URL]");
const { values: a } = parseArgs({ options: {
  tournament: { type: "string" }, rpc: { type: "string", default: "https://rpc.magicblock.app/devnet" },
  send: { type: "boolean" }, "dry-run": { type: "boolean" }, keys: { type: "string" },
  buy: { type: "string" }, pair: { type: "string" }, "cash-out": { type: "string" },
} });
const actions = [a.buy, a.pair, a["cash-out"]].filter((v): v is string => v !== undefined);
if (!a.send) {
  if (actions.length || a.keys) throw new Error("Offline plan needs no keys or actions");
  console.log("Tournament", a.tournament === undefined ? "active" : String(tournamentNumber(a.tournament)));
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
  const slotNow = await conn.getSlot();
  const now = await conn.getBlockTime(slotNow);
  if (now === null) throw new Error("No cluster clock");
  const signers = a.pair !== undefined ? bots.slice(0, 2) : [bots[index]];
  const wallet = signers[0].publicKey;
  const state = await readWallet(conn, wallet);
  const config = configFor(state);
  const n = tournamentNumber(a.tournament, state.tournament?.n);
  if (n > config.latestTournament) throw new Error("Tournament has not opened");
  const run = botRun(a.keys, bots.map(b => b.publicKey), config.usdcMint, n);
  const action = a.pair !== undefined ? "pair" : a.buy !== undefined ? "buy" : "cash-out";
  const step = action + "-" + index;
  if (run.done(step)) {
    console.log("Already confirmed", step, "Tournament", n);
    process.exit(0);
  }
  if (a.buy !== undefined || a.pair !== undefined) {
    const opener = bots[0].publicKey;
    const first = wallet.equals(opener) ? state : await readWallet(conn, opener);
    await checkPairCapacity(key => conn.getAccountInfo(key), accountPda(opener), accountPda(bots[1].publicKey),
      now, run.paired(first.account?.nextMatch ?? 0n));
  }
  let ixs: TransactionInstruction[];
  if (a.pair !== undefined) {
    const other = await readWallet(conn, signers[1].publicKey);
    if (!state.account || !other.account) throw new Error("Buy Gemas first");
    const match = run.matchNumber(index, state.account.nextMatch);
    if (state.account.nextMatch > match) {
      console.log("Already paired", match);
      process.exit(0);
    }
    requireOpen(state, n, now);
    if (state.account.nextMatch !== match || state.account.openMatches || other.account.openMatches) {
      throw new Error("Finish the previous round and check the opener counter");
    }
    ixs = botPair([wallet, signers[1].publicKey], index, match);
    console.log("Match", `${accountPda(wallet).toBase58()}-${match}`, rounds[index]);
  } else {
    ixs = a.buy !== undefined ? botPurchase(state, wallet, index, now, n) : botCashOut(state, wallet);
  }
  if (!ixs.length) {
    if (a.buy !== undefined) run.record(step, slotNow);
    console.log("Already complete", step);
    process.exit(0);
  }
  const lifetime = await conn.getLatestBlockhash();
  const tx = compileTx(wallet, lifetime.blockhash, ixs, { units: 500_000 });
  tx.sign(signers);
  const slot = await sendRehearsal(conn, tx, lifetime, `${step} Tournament ${n}`);
  run.record(step, slot);
}
