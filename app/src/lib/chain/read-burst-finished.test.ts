import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLOCK_PUZZLE_PROGRAM_ID } from "@/games/block-puzzle/chain";
import type { MatchPage } from "@/server/history/reads";
import coreIdl from "./idl/tesoro_core.json";

const mocks = vi.hoisted(() => ({ fetchNullable: vi.fn(), readAssignment: vi.fn() }));
vi.mock("./client", () => ({
  getChain: () => ({ core: { account: { matchState: { fetchNullable: mocks.fetchNullable } } } }),
  getBurst: () => ({ readAssignment: mocks.readAssignment }),
}));

const { fetchMatch } = await import("./read");

const coder = new Program(coreIdl as unknown as Idl, new AnchorProvider(new Connection("http://localhost:8899"), {} as never, {})).coder.accounts;
const arr = (k: PublicKey) => Array.from(k.toBytes());

/** A Block Burst Match `finalize` settled (a public win of the joiner) whose account is not closed yet. */
async function settledBurst(opener: PublicKey, joiner: PublicKey) {
  const party = (p: PublicKey) => ({ player: arr(p), signer: arr(p), limitFrom: new BN(0) });
  const inner = {
    id: { opener: arr(opener), n: new BN(9) },
    meta: { private: false, asset: 0 },
    game: arr(BLOCK_PUZZLE_PROGRAM_ID),
    settleAuthority: arr(Keypair.generate().publicKey),
    deploySlot: new BN(1),
    entry: new BN(5_000_000),
    openedAt: new BN(1_000),
    deadline: new BN(4_600),
    deadlineAbs: new BN(600_000),
    a: party(opener),
    b: party(joiner),
    pairedAt: new BN(1_010),
    tournament: new BN(1),
    stage: { closed: {} },
    kind: { win: { winner: 1 } },
  };
  return coder.decode("matchState", await coder.encode("matchState", { bump: 255, rulesVersion: 2, inner, listingEpoch: 0, payer: opener, opponent: null }));
}

const page = (opener: PublicKey, joiner: PublicKey): MatchPage => ({
  id: `${opener.toBase58()}-9`,
  game: "block-puzzle",
  entry: 5,
  status: "settled",
  kind: 0,
  challenge: false,
  asset: 0,
  openedAt: 1_000_000,
  settledAt: 1_900_000,
  sides: [{ player: opener.toBase58(), funder: opener.toBase58() }, { player: joiner.toBase58(), funder: joiner.toBase58() }],
  winnerSide: 1,
  winner: joiner.toBase58(),
  loser: opener.toBase58(),
  points: 500,
  season: 1,
  fees: { platform: 0, studio: 0, leaderboard: 0 },
  chunks: 1,
  scores: [200, 410],
  parties: [],
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("a settled Block Burst Match whose Assignment finalize closed (ticket 11)", () => {
  it("takes its scores from the history while the core account still says who won", async () => {
    const [opener, joiner] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
    mocks.fetchNullable.mockResolvedValue(await settledBurst(opener, joiner));
    mocks.readAssignment.mockResolvedValue(null);
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => page(opener, joiner) });
    vi.stubGlobal("fetch", fetch);
    const m = await fetchMatch(`${opener.toBase58()}-9`, joiner);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`/api/match/${encodeURIComponent(`${opener.toBase58()}-9`)}`]);
    expect(m).toMatchObject({ status: "settled", winner: "joiner", seat: 1 });
    expect(m?.session).toMatchObject({ result: "joiner", scores: [200, 410] });
  });

  it("still says who won when the history has no row yet", async () => {
    const [opener, joiner] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
    mocks.fetchNullable.mockResolvedValue(await settledBurst(opener, joiner));
    mocks.readAssignment.mockResolvedValue(null);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => null }));
    const m = await fetchMatch(`${opener.toBase58()}-9`, joiner);
    expect(m).toMatchObject({ status: "settled", winner: "joiner", session: null });
  });
});
