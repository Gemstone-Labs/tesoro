import { AddressLookupTableAccount, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import coreIdl from "./idl/tesoro_core.json";
import holdemIdl from "./idl/holdem.json";
import duelIdl from "./idl/trading_duel.json";
import vanguardIdl from "./idl/vanguard.json";
import burstIdl from "./idl/block_puzzle.json";
import { HoldemChain } from "../../games/holdem/chain";
import { TradingDuelChain } from "../../games/trading-duel/chain";
import { VanguardChain } from "../../games/vanguard/chain";
import { BlockBurstChain } from "../../games/block-puzzle/live-chain";
import { openTournamentIx } from "./core/ix";
import { closeRemaining, GRACE_MARGIN_SECS } from "./core/settle";
import { CORE_PROGRAM_ID } from "./core-ix";
import { sponsoredInstructions } from "@/server/sponsor/service";
import { MAX_TX_BYTES, sizeOf } from "./tx-size";

/**
 * Ticket 11: `finalize` also names the operator, who gets the Assignment's rent back: about 2 bytes through the sponsor's table
 * (the operator is in it) and 1 byte from the keeper (the operator is the caller). The largest closing `core/closing.ts` builds
 * for a public win that fits today: at the end of the pairing Tournament's grace the next Tournament opens first and both are
 * credited, both Players limited. Three missed Tournaments did not fit before ticket 11 either (paid-entry ticket 12).
 */
const mocks = vi.hoisted(() => ({ closing: null as null | ((payer: PublicKey) => { prefix: TransactionInstruction[]; remaining: unknown[] }) }));
vi.mock("./core/closing", () => ({ closingAccounts: async (_conn: unknown, _match: unknown, payer: PublicKey) => ({ match: { stage: "active" }, ...mocks.closing!(payer) }) }));

const key = () => Keypair.generate().publicKey;
const usdo = { usdoMint: key() };
const side = () => ({ player: key(), limitFrom: 1n });
const NOW = 1_800_000_000;

function graceBoundary(payer: PublicKey) {
  const paired = { n: 7n, start: NOW - 7 * 86_400, end: NOW - 3_600, sealGraceSecs: 3_600, pool: 0n };
  return { prefix: [openTournamentIx(8n, payer, usdo)], remaining: closeRemaining({ private: false, a: side(), b: side(), paired, latest: 8n } as never, NOW - GRACE_MARGIN_SECS / 2) };
}

/** The sponsor's lookup table, as `app/scripts/sponsor-lookup-table.mjs` fills it. */
function sponsorTable(operator: PublicKey, relayer: PublicKey): AddressLookupTableAccount {
  const games: [string, string][] = [
    ["5WVV5k7ZrLP4LQ6mTpToLppF41cq2kasmW2bTnXVo7dj", "config"],
    ["CjhY1WkwetHYx56uvqRGGA3XuyShXrALSZkB3GjVusbE", "config"],
    ["CNETsX9Gc78iApRNiGyAtiERKiHeD1yhHS8MwrfBAYyj", "config"],
    ["TS3iowavNFV2pMUrHcbmGNC9SW2Vv54i52DqjKebYKH", "tables"],
  ];
  const addresses = [CORE_PROGRAM_ID, SystemProgram.programId, operator, relayer];
  for (const [id, config] of games) {
    const program = new PublicKey(id);
    addresses.push(program, ...[config, "authority"].map((s) => PublicKey.findProgramAddressSync([Buffer.from(s)], program)[0]));
  }
  return new AddressLookupTableAccount({ key: key(), state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses } });
}

type Finalizing = { finalizeIx(caller: PublicKey, a: unknown): Promise<TransactionInstruction[] | null> };
const GAMES: [string, () => Finalizing][] = [
  ["Hold'em", () => new HoldemChain(holdemIdl as never, coreIdl) as never],
  ["Trading Duel", () => new TradingDuelChain(duelIdl as never, coreIdl) as never],
  ["Vanguard", () => new VanguardChain(vanguardIdl as never, coreIdl) as never],
  ["Block Burst", () => new BlockBurstChain(burstIdl as never, coreIdl) as never],
];

describe("a public finalize at the grace boundary still fits with the operator named (ticket 11)", () => {
  for (const [name, make] of GAMES) {
    it(`${name}: sent by the relayer with the sponsor's table${name === "Block Burst" ? "" : ", and by the keeper as the operator"}`, async () => {
      const [operator, relayer] = [key(), key()];
      const a = { address: key(), tesoroMatch: key(), generation: 0, index: 3, epoch: 9, startDeadline: 0, payer: operator, players: [key(), key()], signers: [key(), key()], speed: 0 };
      mocks.closing = graceBoundary;
      const chain = make();
      const fin = (await chain.finalizeIx(relayer, a))!;
      expect(fin.at(-1)!.keys.some((k) => k.pubkey.equals(operator) && k.isWritable)).toBe(true);
      const sponsored = sizeOf(relayer, sponsoredInstructions({ cu: 400_000, ixs: fin, assignment: null }), { tables: [sponsorTable(operator, relayer)] }).bytes;
      console.log(`${name}: ${sponsored} B sponsored`);
      expect(sponsored).toBeLessThanOrEqual(MAX_TX_BYTES);
      // Block Burst's event accounts put its keeper finalize over the packet already (paid-entry ticket 12).
      if (name === "Block Burst") return;
      const byKeeper = sponsoredInstructions({ cu: 400_000, ixs: (await chain.finalizeIx(operator, a))!, assignment: null });
      const keeper = sizeOf(operator, byKeeper, { legacy: true }).bytes;
      console.log(`${name}: ${keeper} B from the keeper`);
      expect(keeper).toBeLessThanOrEqual(MAX_TX_BYTES);
    });
  }
});
