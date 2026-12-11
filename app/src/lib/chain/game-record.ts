import * as coreV2 from "./core/pdas";
import { PublicKey } from "@solana/web3.js";

/** The loader every Game program is deployed through. */
export const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

const s = (v: string) => Buffer.from(v);

/** A Game's record in tesoro_core: `["v2", "game", program_id]` (docs/adr/0013). */
export const gameRecordPda = (game: PublicKey) => coreV2.gameRecordPda(game);

/** The program's ProgramData; tesoro_core reads the deploy slot from it to tell whether the Game is listed. */
export const programDataPda = (game: PublicKey) => PublicKey.findProgramAddressSync([game.toBuffer()], UPGRADEABLE_LOADER)[0];

/** The three accounts every `open_match` names for its Game. */
export const gameAccounts = (game: PublicKey) => ({
  gameRecord: gameRecordPda(game),
  gameProgram: game,
  programData: programDataPda(game),
});

/** Matches one opener-to-joiner pair has started today: `["v2", "pair", opener Account, joiner Account]`. */
export const pairPda = (openerAccount: PublicKey, joinerAccount: PublicKey) => coreV2.pairPda(openerAccount, joinerAccount);

/** The PDA an immutable Game program signs with to register or change itself. */
export const registerPda = (game: PublicKey) => PublicKey.findProgramAddressSync([s("tesoro-register")], game)[0];
