/** One devnet action at a time. A Match must finish in the Game before the next round. */
import { parseArgs } from "node:util";
import { join } from "node:path";
import { Connection, Keypair, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { accountPda, matchPda } from "../../app/src/lib/chain/core/pdas.ts";
import { decodeMatch, readWallet } from "../../app/src/lib/chain/core/state.ts";
import { GAME_IDS } from "../../app/src/lib/chain/games.ts";
import { compileTx } from "../../app/src/lib/chain/tx-fit.ts";
import { assertCluster, clusterOf, exitOnUnknownFlag, loadKeypair } from "./cli-args.ts";
import { sendRehearsal } from "./paid-devnet.ts";
import { assignmentOf, checkPairCapacity, botRun, localApp, pairsNeeded, requireOpen, sponsoredPair, tournamentNumber, BOT_PURCHASES, botCashOut, botPair, botPurchase, botScores, configFor, rounds } from "./paid-bots.ts";

exitOnUnknownFlag(process.argv.slice(2), { bare: ["dry-run", "send"], valued: ["tournament", "rpc", "keys", "buy", "pair", "cash-out", "app", "rounds"] },
  "Usage: paid-bots-cli [--dry-run | --send --keys DIR (--buy I | --pair I --app URL | --cash-out I)] [--rounds K] [--tournament N] [--rpc URL]");
const { values: a } = parseArgs({ options: {
  tournament: { type: "string" }, rpc: { type: "string", default: "https://rpc.magicblock.app/devnet" },
  send: { type: "boolean" }, "dry-run": { type: "boolean" }, keys: { type: "string" },
  buy: { type: "string" }, pair: { type: "string" }, "cash-out": { type: "string" },
  // The app whose sponsor builds the entries and assigns the table; the 1v1 rounds this rehearsal pairs, counted from round 0.
  app: { type: "string" }, rounds: { type: "string", default: String(rounds.length) },
} });
const actions = [a.buy, a.pair, a["cash-out"]].filter((v): v is string => v !== undefined);
if (!a.send) {
  if (actions.length || a.keys || a.app) throw new Error("Offline plan needs no keys, app or actions");
  console.log("Tournament", a.tournament === undefined ? "active" : String(tournamentNumber(a.tournament)));
  const [ana, ben] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
  console.table(rounds.map((r, i) => ({
    ...r, bytes: compileTx(ana, ana.toBase58(), botPair([ana, ben], i), { units: 500_000 }).serialize().length,
  })));
  console.log("Devnet USDC per bot", BOT_PURCHASES, "illustrative TXP with a five-rider finish", botScores());
} else {
  if (a["dry-run"] || !a.keys || actions.length !== 1 || !/^\d+$/.test(actions[0])) throw new Error("Use --keys DIR and exactly one of --buy I, --pair I or --cash-out I");
  const index = Number(actions[0]);
  const total = /^\d+$/.test(a.rounds!) ? Number(a.rounds) : NaN;
  pairsNeeded(total, 0, false);
  if (index >= (a.pair !== undefined ? total : BOT_PURCHASES.length)) throw new Error("Invalid bot or round index (a round must be below --rounds)");
  if ((a.pair !== undefined) !== (a.app !== undefined)) throw new Error("--pair needs --app http://127.0.0.1:PORT (and only --pair takes it)");
  const origin = a.app === undefined ? null : localApp(a.app);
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
      now, pairsNeeded(total, run.paired(first.account?.nextMatch ?? 0n), a.pair !== undefined));
  }
  let ixs: TransactionInstruction[];
  if (a.pair !== undefined) {
    const other = await readWallet(conn, signers[1].publicKey);
    if (!state.account || !other.account) throw new Error("Buy Gemas first");
    const match = run.matchNumber(index, state.account.nextMatch);
    const address = matchPda(accountPda(wallet), match);
    const info = await conn.getAccountInfo(address);
    const m = info && decodeMatch(info.data);
    const round = rounds[index];
    if (m && (!m.game.equals(GAME_IDS[round.game]) || m.private !== round.privateMatch || !m.a.signer.equals(wallet))) {
      throw new Error(`Match ${address} is not round ${index}`);
    }
    const exists = async (key: PublicKey) => !!(await conn.getAccountInfo(key, "confirmed"));
    // Chain state decides: closed (settled, refunded or gone), or joined with its table, is paired; a landed open resumes at the join, a landed join at its table.
    const tabled = !!m?.b && (await exists(assignmentOf(round.game, address)));
    if (state.account.nextMatch > match && (!m || tabled || m.stage === "closed")) {
      console.log("Already paired", match, m ? m.stage : "closed");
      process.exit(0);
    }
    const from = !m ? "open" : m.b ? "table" : "join";
    if (from !== "table") requireOpen(state, n, now);
    if (from === "open" && (state.account.nextMatch !== match || state.account.openMatches)) {
      throw new Error("Finish the previous round and check the opener counter");
    }
    if (from === "join" && state.account.nextMatch !== match + 1n) throw new Error("Unexpected opener counter");
    if (from !== "table" && other.account.openMatches) throw new Error("The joiner still has an open Match: finish the previous round");
    console.log("Match", `${accountPda(wallet).toBase58()}-${match}`, round, from === "open" ? "" : `resuming at the ${from}`);
    const paired = await sponsoredPair({ origin: origin!, bots: [signers[0], signers[1]], index, n: match, from, exists });
    console.log("Paired", { open: paired.open, join: paired.join, assignment: paired.table.toBase58() });
    run.record(step, await conn.getSlot());
    process.exit(0);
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
