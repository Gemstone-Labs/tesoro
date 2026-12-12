import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BN } from "@coral-xyz/anchor";
import { AddressLookupTableAccount, AddressLookupTableProgram, Keypair, PublicKey, Transaction, VersionedTransaction, type Connection } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "./idl/tesoro_core.json";
import holdemIdl from "./idl/holdem.json";
import duelIdl from "./idl/trading_duel.json";
import vanguardIdl from "./idl/vanguard.json";
import burstIdl from "./idl/block_puzzle.json";
import { HoldemChain, keypairSigner } from "../../games/holdem/chain";
import { ASSETS, TradingDuelChain } from "../../games/trading-duel/chain";
import { VanguardChain } from "../../games/vanguard/chain";
import { BlockBurstChain } from "../../games/block-puzzle/live-chain";
import { encodeWith } from "./core/idl-fixture";
import { configPda, tournamentPda, txpRecordPda, usdoMintPda } from "./core/pdas";
import { planTransaction } from "@/server/sponsor/rules";
import { sponsoredInstructions } from "@/server/sponsor/service";
import { MAX_TX_BYTES, checkedV0, instructionName } from "./tx-size";

const key = () => Keypair.generate().publicKey;
const operator = Keypair.generate();
const relayer = Keypair.generate();
const wallet = Keypair.generate();
const blockhash = key().toBase58();

// Read the rollout script's actual address list. A second copy can pass while the deployed table misses a Game.
const script = fileURLToPath(new URL("../../../scripts/sponsor-lookup-table.mjs", import.meta.url));
const addresses = execFileSync(process.execPath, [script, "plan", operator.publicKey.toBase58(), relayer.publicKey.toBase58()], { encoding: "utf8" })
  .trim()
  .split("\n")
  .map((s) => new PublicKey(s));
const table = new AddressLookupTableAccount({ key: key(), state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses } });

it("the entire sponsor table can be extended in one packet", () => {
  const payer = key();
  const extend = AddressLookupTableProgram.extendLookupTable({ lookupTable: table.key, authority: payer, payer, addresses });
  const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(extend);
  expect(tx.serialize({ requireAllSignatures: false }).length).toBeLessThanOrEqual(MAX_TX_BYTES);
});

const GAMES = [
  { name: "Hold'em", idl: holdemIdl, Chain: HoldemChain },
  { name: "Trading Duel", idl: duelIdl, Chain: TradingDuelChain },
  { name: "Vanguard", idl: vanguardIdl, Chain: VanguardChain },
  { name: "Block Burst", idl: burstIdl, Chain: BlockBurstChain },
];

const HOUR = 3600;
const cases = [
  { label: "running", opens: 0, latest: 1, grace: HOUR, elapsed: -HOUR },
  { label: "grace boundary with the next Tournament open", opens: 0, latest: 2, grace: HOUR, elapsed: HOUR - 60 },
  { label: "grace boundary", opens: 1, latest: 1, grace: HOUR, elapsed: HOUR - 60 },
  { label: "one missed", opens: 1, latest: 1, grace: HOUR, elapsed: HOUR + 600 },
  { label: "two missed", opens: 2, latest: 1, grace: HOUR, elapsed: 2 * HOUR + 600 },
  { label: "three missed", opens: 3, latest: 1, grace: HOUR, elapsed: 3 * HOUR + 600 },
  // A long grace was snapshotted at pairing. Tournament 2 has a shorter grace, so 3–5 can be due while
  // either 1 or 5 may still receive TXP. Tournament 2 also costs a distinct previous key in the first open.
  { label: "three missed at the grace boundary", opens: 3, latest: 2, grace: 4.5 * HOUR, elapsed: 4.5 * HOUR - 60 },
];

// Both Players have Entry Limits and use different shards. A collision would save 33 bytes per Tournament.
const ana = new PublicKey(new Uint8Array(32).fill(1));
const ben = new PublicKey(new Uint8Array(32).fill(32));
const side = (p: PublicKey) => ({ player: [...p.toBytes()], signer: [...key().toBytes()], limit_from: new BN(1) });

async function fixture(game: PublicKey, { latest, grace, elapsed }: typeof cases[number]) {
  const match = key();
  const end = Math.floor(Date.now() / 1000) - elapsed;
  const tournament = (n: number, seconds: number) => encodeWith("Tournament", {
    n: new BN(n), end: new BN(end + (n - 1) * HOUR), rules: { seal_grace_secs: new BN(seconds) },
  });
  const accounts = new Map([
    [match.toBase58(), await encodeWith("MatchState", { inner: { stage: { Active: {} }, tournament: new BN(1), a: side(ana), b: side(ben) } })],
    [configPda().toBase58(), await encodeWith("Config", { usdo_mint: usdoMintPda(), latest_tournament: new BN(latest), settings: { tournament_secs: new BN(HOUR), seal_grace_secs: new BN(HOUR) } })],
    [tournamentPda(1n).toBase58(), await tournament(1, grace)],
    [tournamentPda(2n).toBase58(), await tournament(2, HOUR)],
  ]);
  const sent: Transaction[] = [];
  const base = {
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 100 }),
    sendRawTransaction: async (wire: Buffer) => {
      expect(wire.length).toBeLessThanOrEqual(MAX_TX_BYTES);
      sent.push(Transaction.from(wire));
      return `sig-${sent.length}`;
    },
    confirmTransaction: async () => ({ value: { err: null } }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => ({ data: accounts.get(k.toBase58()) })),
  } as unknown as Connection;
  const address = PublicKey.findProgramAddressSync([Buffer.from("assign"), match.toBuffer()], game)[0];
  const pair = (): [PublicKey, PublicKey] => [key(), key()];
  const assignment = { address, tesoroMatch: match, generation: 0, index: 3, epoch: 9, startDeadline: 0, payer: operator.publicKey, players: pair(), signers: pair(), speed: 0, asset: ASSETS[0] };
  return { base, assignment, sent };
}

describe.each(GAMES)("$name public finalize", ({ idl, Chain }) => {
  it.each(cases)("sponsored, $label", async (shape) => {
    const game = new PublicKey(idl.address);
    const { base, assignment } = await fixture(game, shape);
    const chain = new Chain(idl as never, coreIdl, { base });
    const ixs = (await chain.finalizeIx(relayer.publicKey, assignment))!;
    const plan = planTransaction(ixs, { relayer: relayer.publicKey, player: wallet.publicKey, isGame: (p) => p.equals(game) });
    expect(plan.opens).toHaveLength(shape.opens);
    const keys = ixs.at(-1)!.keys;
    expect(keys.some((k) => k.pubkey.equals(operator.publicKey) && k.isWritable)).toBe(true);
    for (const n of [shape.latest + shape.opens, ...(shape.elapsed < shape.grace ? [1] : [])]) {
      for (const player of [ana, ben]) expect(keys.some((k) => k.pubkey.equals(txpRecordPda(BigInt(n), player)))).toBe(true);
    }
    const instructions = sponsoredInstructions({ cu: plan.cu, ixs, assignment: null });
    const tx = new VersionedTransaction(checkedV0(relayer.publicKey, blockhash, instructions, [table]));
    tx.sign([relayer]);
    const bytes = tx.serialize().length;
    expect(bytes).toBeLessThanOrEqual(MAX_TX_BYTES);
  });

  it("stops before finalize when the Tournament opens fail confirmation", async () => {
    const { base, assignment, sent } = await fixture(new PublicKey(idl.address), cases.at(-1)!);
    base.confirmTransaction = async () => { throw new Error("open failed"); };
    const chain = new Chain(idl as never, coreIdl, { base });
    await expect(chain.finalize(keypairSigner(wallet), assignment)).rejects.toThrow("open failed");
    expect(sent).toHaveLength(1);
    expect(sent[0].instructions.map(instructionName)).toEqual(["compute_budget", ...Array(3).fill("tesoro_core.open_tournament")]);
  });

  for (const [who, caller] of [["wallet", wallet], ["keeper", operator]] as const) {
    it.each(cases)(`${who}, $label`, async (shape) => {
      const { base, assignment, sent } = await fixture(new PublicKey(idl.address), shape);
      const chain = new Chain(idl as never, coreIdl, { base });
      const sig = await chain.finalize(keypairSigner(caller), assignment);
      expect(sig).toBe(`sig-${sent.length}`);
      expect(sent.every((tx) => tx.feePayer?.equals(caller.publicKey) && tx.verifySignatures())).toBe(true);
      const steps = sent.flatMap((tx) => tx.instructions.map(instructionName)).filter((s) => s !== "compute_budget");
      expect(steps).toEqual([...Array(shape.opens).fill("tesoro_core.open_tournament"), `${idl.metadata.name}.finalize`]);
      if (shape.opens === 0 || (shape.opens === 1 && shape.elapsed > shape.grace)) expect(sent).toHaveLength(1);
    });
  }
});
