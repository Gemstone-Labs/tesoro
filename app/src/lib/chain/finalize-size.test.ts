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
import { extendBatches, sponsorTableAddresses } from "../../../scripts/sponsor-lookup-table-plan.mjs";

const key = () => Keypair.generate().publicKey;
const operator = Keypair.generate();
const relayer = Keypair.generate();
const wallet = Keypair.generate();
const keeper = Keypair.generate();
const blockhash = key().toBase58();

// The rollout script's own address list (the CLI prints the same module). A second copy can pass while the deployed table misses a Game.
const addresses = sponsorTableAddresses({ operator: operator.publicKey, relayer: relayer.publicKey, railcarTables: 2 });
const table = new AddressLookupTableAccount({ key: key(), state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses } });

it("the script's plan prints the addresses the tests use", () => {
  const script = fileURLToPath(new URL("../../../scripts/sponsor-lookup-table.mjs", import.meta.url));
  const printed = execFileSync(process.execPath, [script, "plan", operator.publicKey.toBase58(), relayer.publicKey.toBase58(), "--railcar-tables", "2"], { encoding: "utf8" }).trim().split("\n");
  expect(printed).toEqual(addresses.map((a) => a.toBase58()));
});

it("the whole sponsor table is extended in batches that each fit one packet", () => {
  const payer = key();
  const batches = extendBatches(addresses);
  expect(batches.flat()).toEqual(addresses);
  for (const batch of batches) {
    const extend = AddressLookupTableProgram.extendLookupTable({ lookupTable: table.key, authority: payer, payer, addresses: batch });
    const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(extend);
    expect(tx.serialize({ requireAllSignatures: false }).length).toBeLessThanOrEqual(MAX_TX_BYTES);
  }
});

const GAMES = [
  { name: "Hold'em", idl: holdemIdl, Chain: HoldemChain },
  { name: "Trading Duel", idl: duelIdl, Chain: TradingDuelChain },
  { name: "Vanguard", idl: vanguardIdl, Chain: VanguardChain },
  { name: "Block Burst", idl: burstIdl, Chain: BlockBurstChain },
];

const HOUR = 3600;
const threeMissed = { label: "three missed", opens: 3, latest: 1, grace: HOUR, elapsed: 3 * HOUR + 600 };
const cases = [
  { label: "running", opens: 0, latest: 1, grace: HOUR, elapsed: -HOUR },
  { label: "grace boundary with the next Tournament open", opens: 0, latest: 2, grace: HOUR, elapsed: HOUR - 60 },
  { label: "grace boundary", opens: 1, latest: 1, grace: HOUR, elapsed: HOUR - 60 },
  { label: "one missed", opens: 1, latest: 1, grace: HOUR, elapsed: HOUR + 600 },
  { label: "two missed", opens: 2, latest: 1, grace: HOUR, elapsed: 2 * HOUR + 600 },
  threeMissed,
  // A long grace was snapshotted at pairing. Tournament 2 has a shorter grace, so 3–5 can be due while
  // either 1 or 5 may still receive TXP. Tournament 2 also costs a distinct previous key in the first open.
  { label: "three missed at the grace boundary", opens: 3, latest: 2, grace: 4.5 * HOUR, elapsed: 4.5 * HOUR - 60 },
];

// Both Players have Entry Limits and use different shards. A collision would save 33 bytes per Tournament.
const ana = new PublicKey(new Uint8Array(32).fill(1));
const ben = new PublicKey(new Uint8Array(32).fill(32));
const side = (p: PublicKey) => ({ player: [...p.toBytes()], signer: [...key().toBytes()], limit_from: new BN(1) });

// `shift` moves every Tournament number, `players` the two sides and `index` the Table: what stays the same across fixtures
// is shared by every Match.
async function fixture({ idl, Chain }: typeof GAMES[number], { latest, grace, elapsed, opens }: typeof cases[number], { shift = 0, players = [ana, ben], index = 3 } = {}) {
  const game = new PublicKey(idl.address);
  const match = key();
  const end = Math.floor(Date.now() / 1000) - elapsed;
  const tournament = (n: number, seconds: number) => encodeWith("Tournament", {
    n: new BN(n + shift), end: new BN(end + (n - 1) * HOUR), rules: { seal_grace_secs: new BN(seconds) },
  });
  const config = (n: number) => encodeWith("Config", {
    usdo_mint: usdoMintPda(), latest_tournament: new BN(n + shift), settings: { tournament_secs: new BN(HOUR), seal_grace_secs: new BN(HOUR) },
  });
  const accounts = new Map([
    [match.toBase58(), await encodeWith("MatchState", { inner: { stage: { Active: {} }, tournament: new BN(1 + shift), a: side(players[0]), b: side(players[1]) } })],
    [configPda().toBase58(), await config(latest)],
    [tournamentPda(BigInt(1 + shift)).toBase58(), await tournament(1, grace)],
    [tournamentPda(BigInt(2 + shift)).toBase58(), await tournament(2, HOUR)],
  ]);
  async function advanceTo(n: number) {
    accounts.set(configPda().toBase58(), await config(n));
    accounts.set(tournamentPda(BigInt(n + shift)).toBase58(), await tournament(n, HOUR));
  }
  const sent: Transaction[] = [];
  const base = {
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 100 }),
    sendRawTransaction: async (wire: Buffer) => {
      expect(wire.length).toBeLessThanOrEqual(MAX_TX_BYTES);
      sent.push(Transaction.from(wire));
      return `sig-${sent.length}`;
    },
    confirmTransaction: async () => {
      if (instructionName(sent.at(-1)!.instructions.at(-1)!) === "tesoro_core.open_tournament") await advanceTo(latest + opens);
      return { value: { err: null } };
    },
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => ({ data: accounts.get(k.toBase58()) })),
  } as unknown as Connection;
  const address = PublicKey.findProgramAddressSync([Buffer.from("assign"), match.toBuffer()], game)[0];
  const pair = (): [PublicKey, PublicKey] => [key(), key()];
  const assignment = { address, tesoroMatch: match, generation: 0, index, epoch: 9, startDeadline: 0, payer: operator.publicKey, players: pair(), signers: pair(), speed: 0, asset: ASSETS[0] };
  return { game, chain: new Chain(idl as never, coreIdl, { base }), base, assignment, sent, advanceTo };
}

describe.each(GAMES)("$name public finalize", (entry) => {
  // A Game or core account the program adds to finalize later must reach the table too, or the sponsor's packet grows unseen.
  // A Game's 64 Tables stay out (the sizes below fit without them).
  it("every account the largest finalize shares with other Matches is in the sponsor table", async () => {
    const largest = cases.at(-1)!;
    const keysOf = async (o: { shift: number; players: PublicKey[]; index: number }) => {
      const { chain, assignment } = await fixture(entry, largest, o);
      const ixs = (await chain.finalizeIx(relayer.publicKey, assignment))!;
      const invoked = new Set(ixs.map((i) => i.programId.toBase58()));
      return new Set(ixs.flatMap((i) => i.keys).filter((k) => !k.isSigner && !invoked.has(k.pubkey.toBase58())).map((k) => k.pubkey.toBase58()));
    };
    const one = await keysOf({ shift: 0, players: [ana, ben], index: 3 });
    const other = await keysOf({ shift: 40, players: [key(), key()], index: 9 });
    const shared = [...one].filter((k) => other.has(k));
    expect(shared.length).toBeGreaterThan(5);
    expect(shared.filter((k) => !addresses.some((a) => a.toBase58() === k))).toEqual([]);
  });

  it.each(cases)("sponsored, $label", async (shape) => {
    const { game, chain, assignment } = await fixture(entry, shape);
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

  it("uses the latest Tournament if another caller advances it during confirmation", async () => {
    const { chain, base, assignment, sent, advanceTo } = await fixture(entry, threeMissed);
    base.confirmTransaction = async () => {
      // Our first transaction opened 2–4. Tournament 4 is already in grace, so another caller can open 5.
      await advanceTo(5);
      return { context: { slot: 1 }, value: { err: null } };
    };
    await chain.finalize(keypairSigner(wallet), assignment);
    expect(sent).toHaveLength(2);
    const keys = sent[1].instructions.at(-1)!.keys;
    for (const player of [ana, ben]) expect(keys.some((k) => k.pubkey.equals(txpRecordPda(5n, player)))).toBe(true);
  });

  it("sends nothing further if the Match has closed while the opens confirmed", async () => {
    const { chain, base, assignment, sent } = await fixture(entry, threeMissed);
    base.confirmTransaction = async () => {
      base.getMultipleAccountsInfo = async (keys) => keys.map(() => null);
      return { context: { slot: 1 }, value: { err: null } };
    };
    expect(await chain.finalize(keypairSigner(keeper), assignment)).toBe("");
    expect(sent).toHaveLength(1);
  });

  it("does not pay for the same opens again when the RPC still returns the old Config", async () => {
    const { chain, base, assignment, sent } = await fixture(entry, threeMissed);
    base.confirmTransaction = async () => ({ context: { slot: 1 }, value: { err: null } });
    await expect(chain.finalize(keypairSigner(wallet), assignment)).rejects.toThrow("Waiting for the latest Tournament");
    expect(sent).toHaveLength(1);
  });

  it("stops before finalize when the Tournament opens fail confirmation", async () => {
    const { chain, base, assignment, sent } = await fixture(entry, threeMissed);
    base.confirmTransaction = async () => { throw new Error("open failed"); };
    await expect(chain.finalize(keypairSigner(wallet), assignment)).rejects.toThrow("open failed");
    expect(sent).toHaveLength(1);
    expect(sent[0].instructions.map(instructionName)).toEqual(["compute_budget", ...Array(3).fill("tesoro_core.open_tournament")]);
  });

  // The sweep uses the keeper payer, which can also be the Table operator when no separate key is configured.
  for (const [who, caller] of [["wallet", wallet], ["keeper", keeper], ["keeper as operator", operator]] as const) {
    it.each(cases)(`${who}, $label`, async (shape) => {
      const { chain, assignment, sent } = await fixture(entry, shape);
      const sig = await chain.finalize(keypairSigner(caller), assignment);
      expect(sig).toBe(`sig-${sent.length}`);
      expect(sent.every((tx) => tx.feePayer?.equals(caller.publicKey) && tx.verifySignatures())).toBe(true);
      const steps = sent.flatMap((tx) => tx.instructions.map(instructionName)).filter((s) => s !== "compute_budget");
      expect(steps).toEqual([...Array(shape.opens).fill("tesoro_core.open_tournament"), `${entry.idl.metadata.name}.finalize`]);
      if (shape.opens === 0 || (shape.opens === 1 && shape.elapsed > shape.grace)) expect(sent).toHaveLength(1);
    });
  }
});
