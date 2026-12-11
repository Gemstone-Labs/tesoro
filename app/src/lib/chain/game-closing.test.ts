import { type TransactionInstruction, Keypair, type PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "./idl/tesoro_core.json";
import holdemIdl from "./idl/holdem.json";
import duelIdl from "./idl/trading_duel.json";
import vanguardIdl from "./idl/vanguard.json";
import { HoldemChain } from "../../games/holdem/chain";
import { TradingDuelChain } from "../../games/trading-duel/chain";
import { VanguardChain } from "../../games/vanguard/chain";
import { world } from "./core/match-fixture";
import { configPda, shardOf, shardPda, tournamentPda, txpRecordPda } from "./core/pdas";

const k = () => Keypair.generate().publicKey;

const GAMES = [
  { name: "Hold'em", idl: holdemIdl, make: (base: unknown) => new HoldemChain(holdemIdl as never, coreIdl, { base: base as never }) },
  { name: "Trading Duel", idl: duelIdl, make: (base: unknown) => new TradingDuelChain(duelIdl as never, coreIdl, { base: base as never }) },
  { name: "Vanguard", idl: vanguardIdl, make: (base: unknown) => new VanguardChain(vanguardIdl as never, coreIdl, { base: base as never }) },
];

const metas = (ix: TransactionInstruction) => ix.keys.map((m) => m.pubkey.toBase58());

/** The key an instruction passes for its IDL account `name`. */
function named(idl: { instructions: { name: string; accounts: { name: string }[] }[] }, instruction: string, ix: TransactionInstruction, name: string): string {
  const i = idl.instructions.find((x) => x.name === instruction)!.accounts.findIndex((a) => a.name === name);
  return ix.keys[i].pubkey.toBase58();
}

describe.each(GAMES)("$name closes on the paid-entry core", ({ idl, make }) => {
  it("finalize passes core's v2 Config (the local-stack proof found the v1 seed)", async () => {
    const { base, assignment } = await world(false);
    const [finalize] = (await (make(base) as HoldemChain).finalizeIx(k(), assignment))!;
    expect(named(idl as never, "finalize", finalize, "config")).toBe(configPda().toBase58());
  });

  it("a public finalize passes both Accounts, the Tournament and both Players' TXP record and shard", async () => {
    const { base, ana, ben, assignment } = await world(false);
    const ixs = (await (make(base) as HoldemChain).finalizeIx(k(), assignment))!;
    expect(ixs).toHaveLength(1);
    const keys = metas(ixs[0]);
    for (const a of [ana, ben]) {
      expect(keys).toContain(a.toBase58());
      expect(keys).toContain(txpRecordPda(1n, a).toBase58());
      expect(keys).toContain(shardPda(1n, shardOf(a)).toBase58());
    }
    expect(keys).toContain(tournamentPda(1n).toBase58());
    const record = ixs[0].keys.find((m) => m.pubkey.equals(txpRecordPda(1n, ana)))!;
    expect(record.isWritable).toBe(true);
  });

  it("a private finalize passes the Accounts and no TXP accounts", async () => {
    const { base, ana, ben, assignment } = await world(true);
    const ixs = (await (make(base) as HoldemChain).finalizeIx(k(), assignment))!;
    const keys = metas(ixs[0]);
    expect(keys).toContain(ana.toBase58());
    expect(keys).toContain(ben.toBase58());
    for (const a of [ana, ben]) expect(keys).not.toContain(txpRecordPda(1n, a).toBase58());
    expect(keys).not.toContain(tournamentPda(1n).toBase58());
  });

  it("an untabled refund passes the Accounts only, even for a public Match", async () => {
    const { base, match, ana, ben } = await world(false);
    const ix = await (make(base) as HoldemChain).refundUntabledIx(k(), match);
    const keys = metas(ix);
    expect(keys).toContain(ana.toBase58());
    expect(keys).toContain(ben.toBase58());
    expect(keys).not.toContain(tournamentPda(1n).toBase58());
    expect(keys).not.toContain(txpRecordPda(1n, ana).toBase58());
  });

  it("finalize is null once the Match is gone", async () => {
    const { assignment } = await world(false);
    const empty = { getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map(() => null) };
    expect(await (make(empty) as HoldemChain).finalizeIx(k(), assignment)).toBeNull();
  });
});
