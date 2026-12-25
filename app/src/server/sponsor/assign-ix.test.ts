import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { GAME_IDS } from "@/lib/chain/games";
import burstIdl from "@/lib/chain/idl/block_puzzle.json";
import holdemIdl from "@/lib/chain/idl/holdem.json";
import duelIdl from "@/lib/chain/idl/trading_duel.json";
import vanguardIdl from "@/lib/chain/idl/vanguard.json";
import * as burst from "@/games/block-puzzle/live-chain";
import * as holdem from "@/games/holdem/chain";
import * as vanguard from "@/games/vanguard/chain";
import * as duel from "@/games/trading-duel/chain";
import { CORE_ID } from "./rules";
import { assignMatchIx, assignedTable, canAssign, tableGenerationOf } from "./assign-ix";

const k = () => Keypair.generate().publicKey;

describe("assignMatchIx", () => {
  const operator = k();
  const match = k();
  const a = k();
  const b = k();
  const pick = { generation: 3, index: 5, epoch: 9n };

  const cases = [
    ["block-puzzle", burst.configPda(), burst.authorityPda(), burst.assignmentPda(match)],
    ["holdem", holdem.configPda(), holdem.authorityPda(), holdem.assignmentPda(match)],
    ["trading-duel", duel.configPda(), duel.authorityPda(), duel.assignmentPda(match)],
    ["vanguard", vanguard.tablesPda(), vanguard.authorityPda(), vanguard.assignmentPda(match)],
  ] as const;

  it.each(cases)("%s: names the Game's own PDAs, the operator as the only signer", (game, config, authority, assignment) => {
    const ix = assignMatchIx(game, { operator, match, accountA: a, accountB: b, pick });
    expect(ix.programId.toBase58()).toBe(GAME_IDS[game].toBase58());
    expect(ix.keys.map((x) => x.pubkey.toBase58())).toEqual([operator, config, match, a, b, authority, assignment, CORE_ID, SystemProgram.programId].map((x) => x.toBase58()));
    expect(ix.keys.filter((x) => x.isSigner).map((x) => x.pubkey.toBase58())).toEqual([operator.toBase58()]);
  });

  it("encodes generation, index and epoch after the assign_match discriminator", () => {
    const ix = assignMatchIx("holdem", { operator, match, accountA: a, accountB: b, pick });
    expect([...ix.data.subarray(0, 8)]).toEqual([195, 128, 179, 141, 148, 120, 135, 51]);
    expect(ix.data.readUInt16LE(8)).toBe(3);
    expect(ix.data.readUInt16LE(10)).toBe(5);
    expect(ix.data.readBigUInt64LE(12)).toBe(9n);
    expect(ix.data.length).toBe(20);
  });

  it("assigns every Game", () => {
    for (const game of ["block-puzzle", "holdem", "trading-duel", "vanguard"] as const) expect(canAssign(game)).toBe(true);
  });
});

describe("tableGenerationOf", () => {
  it("reads TableConfig.generation after the discriminator, bump and operator", () => {
    const data = Buffer.alloc(8 + 1 + 32 + 2 + 2);
    data.writeUInt16LE(7, 8 + 1 + 32);
    data.writeUInt16LE(50, 8 + 1 + 32 + 2);
    expect(tableGenerationOf(data)).toBe(7);
  });
});

describe("assignedTable", () => {
  it.each([["block-puzzle", burstIdl], ["holdem", holdemIdl], ["trading-duel", duelIdl], ["vanguard", vanguardIdl]] as const)("%s: reads the table its Assignment names", async (_, idl) => {
    const names = (idl.accounts as { name: string }[]).map((a) => a.name);
    expect(names).toContain("Assignment");
    const [p, s] = [[k(), k()], [k(), k()]];
    const data = await new BorshAccountsCoder(idl as unknown as Idl).encode("Assignment", { bump: 254, tesoro_match: k(), generation: 513, index: 7, epoch: new BN("12345678901"), players: p, signers: s, speed: 1, asset: 1, start_deadline: new BN(5), payer: k() });
    expect(assignedTable(data)).toEqual({ generation: 513, index: 7, epoch: 12345678901n });
    expect(assignedTable(data.subarray(0, 52))).toBeNull();
  });
});
