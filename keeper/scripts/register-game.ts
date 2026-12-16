/**
 * Registers a Game program in tesoro_core (`register_game`). The key that signs is the program's UPGRADE AUTHORITY, read by
 * tesoro_core from the program's ProgramData (not the admin); it pays the rent. The settle authority is the Game's
 * `["authority"]` PDA. Registering does not list the Game: the admin does that with `--list` (`list_game`, signed by the admin keypair).
 *
 *   pnpm --filter @tesoro/keeper exec tsx scripts/register-game.ts <game program id> \
 *     --keypair <upgrade authority file> [--rpc <url>] [--cluster test|mainnet] [--program tesoro_core=<ID>] [--dry-run]
 *   pnpm --filter @tesoro/keeper exec tsx scripts/register-game.ts <game program id> --list --keypair <admin file> \
 *     [--listed-days 365] [--rpc <url>]     (lists the build deployed now; its hash is computed here and checked again on chain)
 */
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { adminSigning, parseArgs, programOverrides } from "../src/cli-args.ts";
import { createHash } from "node:crypto";
import { coreIx } from "../../app/src/lib/chain/core-ix.ts";
import { configPda, gameRecordPda } from "../../app/src/lib/chain/core/pdas.ts";
import { programDataOf } from "../src/kit.ts";

const gameAuthorityPda = (game: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("authority")], game)[0];
const programDataPda = programDataOf;

/**
 * The hash `list_game` checks on chain: SHA-256 of a program's executable bytes without trailing zeros, from its ProgramData
 * account data (45-byte header first). `ExtendProgram` appends zeros, so they are not part of the build.
 */
function codeHash(programData: Uint8Array): string {
  const code = Buffer.from(programData).subarray(45);
  let end = code.length;
  while (end > 0 && code[end - 1] === 0) end--;
  return createHash("sha256").update(code.subarray(0, end)).digest("hex");
}

const a = parseArgs(process.argv.slice(2), ["dry-run", "list"]);
const [programArg] = a.positional;
if (!programArg) throw new Error("usage: register-game.ts <game program id> --keypair <upgrade authority file> [--rpc <url>]  |  register-game.ts <game program id> --list --keypair <admin file>");
const game = new PublicKey(programArg);
const { conn: c, keypair: signer } = await adminSigning(a, programOverrides(a.values("program")));
const record = await c.getAccountInfo(gameRecordPda(game));

async function send(ix: ReturnType<typeof coreIx>, what: string) {
  // list_game hashes the whole deployed program: 400,000 to 1,160,000 CU (ticket 10)
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ix);
  if (a.flag("dry-run")) {
    tx.feePayer = signer.publicKey;
    tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash;
    const sim = await c.simulateTransaction(tx);
    console.log("dry run:", sim.value.err ? `WOULD FAIL ${JSON.stringify(sim.value.err)}` : `would succeed, ${sim.value.unitsConsumed} CU`);
    process.exit(sim.value.err ? 1 : 0);
  }
  console.log(what, await sendAndConfirmTransaction(c, tx, [signer]));
}

if (a.flag("list")) {
  if (!record) throw new Error("the Game is not registered yet");
  const pd = await c.getAccountInfo(programDataPda(game));
  if (!pd || pd.data.length < 12) throw new Error("the program's ProgramData cannot be read");
  const hash = codeHash(pd.data);
  const until = Math.floor(Date.now() / 1000) + Number(a.value("listed-days") ?? 365) * 86_400;
  const ix = coreIx(
    "list_game",
    { admin: signer.publicKey, config: configPda(), game_record: gameRecordPda(game), game_program: game, program_data: programDataPda(game) },
    { listed_until: BigInt(until), approved_hash: [...Buffer.from(hash, "hex")] },
  );
  await send(ix, `listed ${game.toBase58()} for build ${hash} until ${new Date(until * 1000).toISOString()}`);
} else {
  const info = await c.getAccountInfo(configPda());
  if (!info) throw new Error("Config does not exist: tesoro_core is not initialised on this cluster");
  if (record) {
    console.log("already registered; changes go through propose_game_change (7-day wait)");
  } else {
    const authority = gameAuthorityPda(game);
    const ix = coreIx(
      "register_game",
      { payer: signer.publicKey, control: signer.publicKey, game_program: game, program_data: programDataPda(game), game_record: gameRecordPda(game), system_program: SystemProgram.programId },
      { settle_authority: authority },
    );
    await send(ix, `registered ${game.toBase58()} settle authority ${authority.toBase58()}`);
  }
}
