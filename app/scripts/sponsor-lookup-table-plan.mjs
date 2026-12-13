// The addresses the sponsor's lookup table must hold (TESORO_SPONSOR_LOOKUP_TABLES): every account a public finalize of the
// four table Games and Railcar shares with other Matches. finalize-size.test.ts and railcar finish-size.test.ts size the
// largest finalizes against exactly this list; sponsor-lookup-table.mjs writes and checks it.
import { PublicKey, SystemProgram } from "@solana/web3.js";

// Program IDs from the IDLs the app builds with, so the plan follows a redeploy to new addresses.
import coreIdl from "../src/lib/chain/idl/tesoro_core.json" with { type: "json" };
import railcarIdl from "../src/lib/chain/idl/railcar.json" with { type: "json" };
import burstIdl from "../src/lib/chain/idl/block_puzzle.json" with { type: "json" };
import holdemIdl from "../src/lib/chain/idl/holdem.json" with { type: "json" };
import duelIdl from "../src/lib/chain/idl/trading_duel.json" with { type: "json" };
import vanguardIdl from "../src/lib/chain/idl/vanguard.json" with { type: "json" };

export const CORE = new PublicKey(coreIdl.address);
export const RAILCAR = new PublicKey(railcarIdl.address);
/** Each table Game's program and the seed of its `TableConfig`, whose `operator` is the payer `finalize` names. */
export const GAMES = {
  "block-puzzle": [new PublicKey(burstIdl.address), "config"],
  holdem: [new PublicKey(holdemIdl.address), "config"],
  "trading-duel": [new PublicKey(duelIdl.address), "config"],
  vanguard: [new PublicKey(vanguardIdl.address), "tables"],
};
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
/** An extension of this many addresses fits one transaction (about 250 B plus 32 B per address). */
export const EXTEND_BATCH = 25;

/** @param {PublicKey} program @param {...(string | Uint8Array)} seeds */
const pda = (program, ...seeds) => PublicKey.findProgramAddressSync(seeds.map((s) => Buffer.from(s)), program)[0];
/** @param {number} index */
export const railcarTablePda = (index) => pda(RAILCAR, "table", Uint8Array.of(index & 0xff, index >> 8));

/**
 * In order, without repeats. `railcarTables` is `RailcarConfig.tables`: finalize names the car's Table.
 * @param {{ operator: PublicKey; relayer?: PublicKey; railcarTables: number }} o
 * @returns {PublicKey[]}
 */
export function sponsorTableAddresses({ operator, relayer, railcarTables }) {
  const out = [CORE, SystemProgram.programId, operator];
  if (relayer) out.push(relayer);
  out.push(TOKEN, pda(CORE, "__event_authority"));
  for (const seed of ["config", "authority", "usdo"]) out.push(pda(CORE, "v2", seed));
  for (const [program, config] of Object.values(GAMES)) {
    out.push(program, pda(program, config), pda(program, "authority"));
    out.push(pda(CORE, "v2", "game", program.toBuffer()), pda(LOADER, program.toBuffer()));
    if (program.equals(GAMES["block-puzzle"][0])) out.push(pda(program, "__event_authority"));
  }
  // Railcar's program is the instruction's own (a program called at the top cannot be looked up); every finalize names one Table.
  out.push(pda(RAILCAR, "authority"), pda(RAILCAR, "__event_authority"), pda(CORE, "v2", "game", RAILCAR.toBuffer()), pda(LOADER, RAILCAR.toBuffer()));
  for (let i = 0; i < railcarTables; i++) out.push(railcarTablePda(i));
  return [...new Map(out.map((k) => [k.toBase58(), k])).values()];
}

/**
 * `addresses` in extensions of at most `EXTEND_BATCH`, in order.
 * @param {PublicKey[]} addresses
 * @returns {PublicKey[][]}
 */
export function extendBatches(addresses) {
  const out = [];
  for (let i = 0; i < addresses.length; i += EXTEND_BATCH) out.push(addresses.slice(i, i + EXTEND_BATCH));
  return out;
}
