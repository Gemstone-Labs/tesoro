/**
 * The sponsor's standalone table assignment, run against the built Games in LiteSVM: `buildTable` makes the transaction,
 * and it must fit its own compute budget and bind the Assignment to the Match. The cost depends on the Match's address
 * (each extra try for the Assignment's bump costs 1,500 CU), so every Game runs many fixed Matches.
 *
 * Needs `tesoro_core.so` and the four head-to-head Games in `target/deploy`, or the directory in TESORO_SO_DIR. Skipped
 * when they are missing. The Match, Accounts and table settings are written directly, with only what `assign_match` reads.
 */
import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedMessage, VersionedTransaction } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import blockPuzzleIdl from "@/lib/chain/idl/block_puzzle.json";
import holdemIdl from "@/lib/chain/idl/holdem.json";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import tradingDuelIdl from "@/lib/chain/idl/trading_duel.json";
import vanguardIdl from "@/lib/chain/idl/vanguard.json";
import { GAME_IDS } from "@/lib/chain/games";
import type { GameId } from "@/lib/mock/types";
import { Assigner, MemoryLeaseStore } from "./assign";
import { MATCH_STATE_FIXTURE } from "./assign-fixture";
import { tableConfigAddress } from "./assign-ix";
import { DEFAULT_LIMITS } from "./policy";
import { CORE_ID } from "./rules";
import { Sponsor, accountPda, type SponsorDeps } from "./service";
import { MemoryUsageStore } from "./store";

const SO_DIR = process.env.TESORO_SO_DIR ?? join(process.cwd(), "..", "target/deploy");
const GAMES: { game: GameId; so: string; idl: unknown }[] = [
  { game: "vanguard", so: "vanguard", idl: vanguardIdl },
  { game: "holdem", so: "holdem", idl: holdemIdl },
  { game: "trading-duel", so: "trading_duel", idl: tradingDuelIdl },
  { game: "block-puzzle", so: "block_puzzle", idl: blockPuzzleIdl },
];
const BUILT = ["tesoro_core", ...GAMES.map((g) => g.so)].every((n) => existsSync(join(SO_DIR, `${n}.so`)));
const CASES = 512;
const NOW = 1_000_000;

const fixed = (label: string) => Keypair.fromSeed(createHash("sha256").update(label).digest());
const find = (program: PublicKey, ...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, program);
const coreCoder = new BorshAccountsCoder(coreIdl as unknown as Idl);

/** A native simulation result: only a rejected one has `err`, only an accepted one `postAccounts`. */
interface Result {
  err?(): unknown;
  meta(): { logs(): string[] };
  postAccounts?(): { address: Uint8Array; account(): { data(): Uint8Array } }[];
}

async function rig({ game, so, idl }: (typeof GAMES)[number]) {
  const lib = await import("litesvm");
  const svm = (new lib.LiteSVM().withSigverify(false) as unknown as { inner: any }).inner;
  const program = GAME_IDS[game];
  svm.addProgram(program.toBytes(), readFileSync(join(SO_DIR, `${so}.so`)));
  svm.addProgram(CORE_ID.toBytes(), readFileSync(join(SO_DIR, "tesoro_core.so")));
  svm.setClock(new lib.Clock(1n, 0n, 0n, 0n, BigInt(NOW)));
  const put = (key: PublicKey, owner: PublicKey, data: Uint8Array) =>
    svm.setAccount(key.toBytes(), new lib.Account(100_000_000n, data, owner.toBytes(), false, 0n));

  const relayer = fixed("relayer");
  const operator = fixed("operator");
  for (const k of [relayer, operator]) svm.airdrop(k.publicKey.toBytes(), 100_000_000_000n);
  const config = tableConfigAddress(game);
  const configBump = find(program, Buffer.from(game === "vanguard" ? "tables" : "config"))[1];
  put(config, program, await new BorshAccountsCoder(idl as Idl).encode("TableConfig", { bump: configBump, operator: operator.publicKey, generation: 1, max_tables: 4 }));

  const wallets = [fixed("ana"), fixed("ben")];
  const players = wallets.map((w) => accountPda(w.publicKey));
  for (const [i, w] of wallets.entries()) {
    const bump = find(CORE_ID, Buffer.from("account"), w.publicKey.toBuffer())[1];
    put(players[i], CORE_ID, await coreCoder.encode("TesoroAccount", { bump, authority: w.publicKey, evm_address: Array(20).fill(0) }));
  }
  const authority = find(program, Buffer.from("authority"))[0];
  const blank = coreCoder.decode("MatchState", MATCH_STATE_FIXTURE) as any;

  /** Writes Match number `n` that Ana opened and Ben joined, and returns its address. */
  const joinedMatch = async (n: number) => {
    const nonce = Buffer.alloc(8);
    nonce.writeBigUInt64LE(BigInt(n));
    const [match, bump] = find(CORE_ID, Buffer.from("match"), players[0].toBuffer(), nonce);
    const side = (i: number) => ({ player: [...players[i].toBytes()], funder: [...players[i].toBytes()], share_bps: 0, signer: [...wallets[i].publicKey.toBytes()] });
    const inner = {
      ...blank.inner,
      id: { opener: [...players[0].toBytes()], n: new BN(n) },
      meta: { ...blank.inner.meta, asset: 0 },
      game: [...program.toBytes()],
      settle_authority: [...authority.toBytes()],
      deadline: new BN(NOW + 300),
      deadline_abs: new BN(NOW + 7 * 86_400),
      a: side(0),
      b: side(1),
      stage: { Active: {} },
    };
    const data = Buffer.alloc(MATCH_STATE_FIXTURE.length);
    (await coreCoder.encode("MatchState", { ...blank, bump, inner })).copy(data);
    put(match, CORE_ID, data);
    return { match, data };
  };

  /** The transaction the sponsor builds when a Player asks for the table of that Match. */
  const buildTable = async (n: number) => {
    const { match, data } = await joinedMatch(n);
    const deps: SponsorDeps = {
      relayer,
      macKey: Buffer.from("test-mac-key"),
      store: new MemoryUsageStore(),
      limits: DEFAULT_LIMITS,
      chain: {
        getTransaction: async () => null,
        balance: async () => 10_000_000_000n,
        account: async (k) => (k.equals(match) ? { owner: CORE_ID, data } : null),
        latestBlockhash: async () => svm.latestBlockhash(),
        send: async () => "unused",
      },
      isListed: async () => true,
      lookupTables: async () => [],
      paused: async () => false,
      alertLowBalance: async () => undefined,
      lowBalance: 0n,
      assigner: new Assigner({ operator, leases: new MemoryLeaseStore(), tables: async () => [{ generation: 1, index: 0, epoch: 3n }], now: () => NOW }),
      now: () => NOW * 1000,
    };
    const built = await new Sponsor(deps).buildTable(wallets[1].publicKey, match);
    return { match, assignment: find(program, Buffer.from("assign"), match.toBuffer())[0], message: VersionedMessage.deserialize(Buffer.from(built.message, "base64")) };
  };

  /** Runs `message` against the chain without changing it; `stored` is the Match key written to the Assignment. */
  const run = (message: VersionedMessage, assignment: PublicKey) => {
    const r: Result = svm.simulateVersionedTransaction(new VersionedTransaction(message).serialize());
    if (!r.postAccounts) return { stored: null, logs: r.meta().logs().join("\n") };
    const after = r.postAccounts().find((a) => new PublicKey(a.address).equals(assignment));
    return { stored: after ? new PublicKey(after.account().data().slice(9, 41)).toBase58() : null, logs: "" };
  };

  return { buildTable, run };
}

/** The same transaction asking for `units` instead. */
function withComputeLimit(message: VersionedMessage, units: number) {
  const tx = TransactionMessage.decompile(message);
  tx.instructions[0] = ComputeBudgetProgram.setComputeUnitLimit({ units });
  return tx.compileToV0Message();
}

describe.skipIf(!BUILT)("the sponsor's standalone table assignment", () => {
  describe.each(GAMES)("$game", (spec) => {
    let svm: Awaited<ReturnType<typeof rig>>;
    beforeAll(async () => {
      svm = await rig(spec);
    });

    it(`fits its budget and writes the Match to the Assignment for ${CASES} Matches`, async () => {
      const failed: { n: number; logs: string }[] = [];
      let exhaustedAtOld = 0;
      for (let n = 1; n <= CASES; n++) {
        const { match, assignment, message } = await svm.buildTable(n);
        const got = svm.run(message, assignment);
        if (got.stored !== match.toBase58()) failed.push({ n, logs: got.logs });
        const old = svm.run(withComputeLimit(message, 40_000), assignment);
        if (old.stored === null) {
          expect(old.logs).toMatch(/exceeded CUs meter|Computational budget exceeded/i);
          exhaustedAtOld++;
        }
      }
      console.info(`${spec.game}: ${exhaustedAtOld} of ${CASES} exhaust 40,000 CU`);
      expect(failed.map((f) => f.n), failed[0]?.logs).toEqual([]);
      // These fixed Matches really exercise the old failure.
      expect(exhaustedAtOld).toBeGreaterThan(0);
    }, 180_000);
  });
});
