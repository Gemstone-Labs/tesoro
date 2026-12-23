import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { BLOCK_PUZZLE_PROGRAM_ID } from "@/games/block-puzzle/chain";
import { decodeMatchRecords } from "@/server/history/events";
import { closeEvents, eventIx } from "@/server/history/fixtures/core-delivery";
import { ingestMatchRecords } from "@/server/history/ingest";
import { matchPage } from "@/server/history/reads";
import { testDb } from "@/server/history/test-db";
import coreIdl from "./idl/tesoro_core.json";
import { chainMatchFromPage, resultOf, toChainMatch } from "./read";

// A fresh in-process Postgres takes several seconds to start when the machine is busy.
vi.setConfig({ testTimeout: 60_000 });

/**
 * On the paid-entry core a Game's `finalize` settles the Match in one step: the account reads Closed with how it ended, and the
 * history writes the same close from the `MatchClosed` event moments later. The result page reads the account first and the
 * history after, so both must say the same thing for every seat: the outcome, the winner, the Gemas moved and the TXP.
 */
const coder = new Program(coreIdl as unknown as Idl, new AnchorProvider(new Connection("http://localhost:8899"), {} as never, {})).coder.accounts;
const arr = (k: PublicKey) => Array.from(k.toBytes());

type Case = { scenario: string; kind: number; winner?: 0 | 1; private: boolean; entry: bigint };
const KINDS = [{ win: {} }, { noShow: {} }, { draw: {} }, { cancelled: {} }, { abandoned: {} }, { gameUpgraded: {} }, { byGame: {} }];
const CASES: Case[] = [
  { scenario: "a public $5 win of the joiner", kind: 0, winner: 1, private: false, entry: 5_000_000n },
  { scenario: "a public $10 win of the opener", kind: 0, winner: 0, private: false, entry: 10_000_000n },
  { scenario: "a private $5 win of the opener", kind: 0, winner: 0, private: true, entry: 5_000_000n },
  { scenario: "a draw", kind: 2, private: false, entry: 5_000_000n },
  { scenario: "a no-show", kind: 1, private: false, entry: 1_000_000n },
  { scenario: "a refund by the Game", kind: 6, private: true, entry: 5_000_000n },
];

async function closedAccount(c: Case, opener: PublicKey, joiner: PublicKey, n: bigint) {
  const kind = c.kind === 0 ? { win: { winner: c.winner } } : KINDS[c.kind];
  const party = (p: PublicKey) => ({ player: arr(p), signer: arr(p), limitFrom: new BN(0) });
  const inner = {
    id: { opener: arr(opener), n: new BN(n.toString()) },
    meta: { private: c.private, asset: 0 },
    game: arr(BLOCK_PUZZLE_PROGRAM_ID),
    settleAuthority: arr(Keypair.generate().publicKey),
    deploySlot: new BN(1),
    entry: new BN(c.entry.toString()),
    openedAt: new BN(1_000),
    deadline: new BN(4_600),
    deadlineAbs: new BN(600_000),
    a: party(opener),
    b: party(joiner),
    pairedAt: new BN(1_010),
    tournament: new BN(c.private ? 0 : 1),
    stage: { closed: {} },
    kind,
  };
  return coder.decode("matchState", await coder.encode("matchState", { bump: 255, rulesVersion: 2, inner, listingEpoch: 0, payer: opener, opponent: null }));
}

describe("the result the closed Match account shows equals what the history recorded", () => {
  for (const [i, c] of CASES.entries()) {
    it(c.scenario, async () => {
      const [opener, joiner] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
      const n = BigInt(i + 1);
      const { rpc } = await testDb();
      const events = closeEvents({ opener, n, game: BLOCK_PUZZLE_PROGRAM_ID, kind: c.kind, winner: c.winner, entry: c.entry, private: c.private, a: opener, b: joiner });
      await ingestMatchRecords(rpc, decodeMatchRecords(events.map((e) => eventIx(e.name, e.data))), { gameOf: () => "block-puzzle", signature: "sig", slot: 1 });
      const page = (await matchPage(rpc, { opener: opener.toBase58(), n }))!;
      const account = await closedAccount(c, opener, joiner, n);
      for (const me of [opener, joiner]) {
        const early = toChainMatch(account, me, null);
        const final = chainMatchFromPage(page, me)!;
        expect(resultOf(early)).toBe(final.status);
        expect(early.winner).toBe(final.winner);
        expect(early.settled).toMatchObject({ delta: final.settled!.delta });
        expect(early.settled!.txp ?? 0).toBe(final.settled!.txp ?? 0);
      }
    });
  }

  it("and those values are the result table's: the public winner burns $5 and earns 500 TXP, the private winner takes $5", async () => {
    const [opener, joiner] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
    expect(toChainMatch(await closedAccount(CASES[0], opener, joiner, 1n), joiner, null).settled).toMatchObject({ delta: -5, txp: 500 });
    expect(toChainMatch(await closedAccount(CASES[2], opener, joiner, 1n), opener, null).settled).toMatchObject({ delta: 5 });
    expect(toChainMatch(await closedAccount(CASES[2], opener, joiner, 1n), joiner, null).settled).toMatchObject({ delta: -5 });
  });
});
