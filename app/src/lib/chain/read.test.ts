import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "./idl/tesoro_core.json";
import { matchPda } from "./core/pdas";
import { canJoinSeat, chainMatchFromPage, toChainMatch } from "./read";
import type { MatchPage } from "@/server/history/reads";

// The same construction as the app client, so field names come out as the app reads them (camelCase).
const coder = new Program(coreIdl as unknown as Idl, new AnchorProvider(new Connection("http://localhost:8899"), {} as never, {})).coder.accounts;
const key = () => Keypair.generate().publicKey;
const arr = (k: PublicKey) => Array.from(k.toBytes());
const HOLDEM = "CjhY1WkwetHYx56uvqRGGA3XuyShXrALSZkB3GjVusbE";

/** A MatchState as Anchor decodes it (camelCase), built through the real coder. Entries are base units (5 Gemas = 5,000,000). */
function state(over: { stage?: object; kind?: object | null; private?: boolean; asset?: number; a?: PublicKey; b?: PublicKey | null }) {
  const opener = over.a ?? key();
  const party = (p: PublicKey) => ({ player: arr(p), signer: arr(key()), limitFrom: new BN(0) });
  const inner = {
    id: { opener: arr(opener), n: new BN(5) },
    meta: { private: over.private ?? false, asset: over.asset ?? 0 },
    game: arr(new PublicKey(HOLDEM)),
    settleAuthority: arr(key()),
    deploySlot: new BN(1),
    entry: new BN(5_000_000),
    openedAt: new BN(1_791_200_000),
    deadline: new BN(1_791_203_600),
    deadlineAbs: new BN(1_791_800_000),
    a: party(opener),
    b: over.b ? party(over.b) : null,
    pairedAt: new BN(0),
    tournament: new BN(1),
    stage: over.stage ?? { open: {} },
    kind: over.kind ?? null,
  };
  return coder.encode("matchState", { bump: 255, rulesVersion: 2, inner, listingEpoch: 0, payer: key(), opponent: null }).then((buf) => coder.decode("matchState", buf));
}

describe("toChainMatch (a MatchState of the paid-entry core)", () => {
  it("names the Match by opener and counter and reads private, asset, entry in whole Gemas and opening time", async () => {
    const opener = key();
    const m = toChainMatch(await state({ a: opener, private: true, asset: 2 }), opener, null);
    expect(m.id).toBe(`${opener.toBase58()}-5`);
    expect(m.n).toBe(5n);
    expect(m.address.equals(matchPda(opener, 5n))).toBe(true);
    expect(m).toMatchObject({ game: "holdem", status: "open", running: null, seat: 0, entry: 5, challenge: true, asset: 2, openedAt: 1_791_200_000_000, deadline: 1_791_203_600, backing: null, backerSeat: null });
  });

  it("maps the stage: Active is active, Closed is settled or refunded by how it ended", async () => {
    const [a, b] = [key(), key()];
    const read = async (stage: object, kind: object | null = null) => toChainMatch(await state({ a, b, stage, kind }), a, null);
    expect(await read({ active: {} })).toMatchObject({ status: "active", running: null, winner: null });
    expect(await read({ closed: {} }, { win: { winner: 0 } })).toMatchObject({ status: "settled", winner: "opener" });
    expect(await read({ closed: {} }, { draw: {} })).toMatchObject({ status: "settled", winner: "draw" });
    expect(await read({ closed: {} }, { noShow: {} })).toMatchObject({ status: "refunded", winner: null });
    expect(await read({ closed: {} }, { byGame: {} })).toMatchObject({ status: "refunded" });
  });

  it("gives each side what the Match did to them: a public win is TXP, a private win both entries", async () => {
    const [a, b] = [key(), key()];
    const pub = await state({ a, b, stage: { closed: {} }, kind: { win: { winner: 1 } } });
    expect(toChainMatch(pub, b, null).settled).toEqual({ fee: 0, delta: -5, txp: 500 });
    expect(toChainMatch(pub, a, null).settled).toEqual({ fee: 0, delta: -5, txp: 0 });
    const priv = await state({ a, b, private: true, stage: { closed: {} }, kind: { win: { winner: 1 } } });
    expect(toChainMatch(priv, b, null).settled).toEqual({ fee: 0, delta: 5, txp: 0 });
    expect(toChainMatch(priv, a, null).settled).toEqual({ fee: 0, delta: -5, txp: 0 });
  });
});

describe("canJoinSeat: nobody joins their own Match", () => {
  it("refuses the opener and allows anyone else", () => {
    const player = key();
    expect(canJoinSeat({ player: arr(player) }, player)).toBe(false);
    expect(canJoinSeat({ player: arr(player) }, key())).toBe(true);
  });
});

describe("a closed Match from the history", () => {
  const a = key();
  const b = key();
  const page: MatchPage = {
    id: `${a.toBase58()}-9`,
    game: "block-puzzle",
    entry: 5,
    status: "settled",
    kind: 0,
    challenge: false,
    asset: 0,
    openedAt: 1_791_200_000_000,
    settledAt: 1_791_200_900_000,
    sides: [{ player: a.toBase58(), funder: a.toBase58() }, { player: b.toBase58(), funder: b.toBase58() }],
    winnerSide: 1,
    winner: b.toBase58(),
    loser: a.toBase58(),
    points: 500,
    season: 3,
    fees: { platform: 0, studio: 0, leaderboard: 0 },
    chunks: 2,
    scores: [200, 410],
    parties: [],
  };
  it("reads as a settled ChainMatch with its winner and scores", () => {
    const m = chainMatchFromPage(page, b)!;
    expect(m).toMatchObject({ id: page.id, status: "settled", seat: 1, winner: "joiner", openedAt: 1_791_200_000_000 });
    expect(m.session).toMatchObject({ settled: true, result: "joiner", scores: [200, 410] });
    expect(m.address.equals(matchPda(a, 9n))).toBe(true);
  });
  it("has no session scores when the history sent a pair of nulls", () => {
    const m = chainMatchFromPage({ ...page, scores: [null, null] as unknown as [number, number] }, b)!;
    expect(m.session).toBeNull();
  });
  it("is null for a Game this app does not play", () => {
    expect(chainMatchFromPage({ ...page, game: "chess" }, null)).toBeNull();
  });
  it("gives the winner's TXP, unknown (null) until the history has recorded the win, 0 for the loser", () => {
    expect(chainMatchFromPage(page, b)!.settled?.txp).toBe(500);
    expect(chainMatchFromPage({ ...page, winner: null, loser: null, points: null }, b)!.settled?.txp).toBeNull();
    expect(chainMatchFromPage({ ...page, winner: null, loser: null, points: null }, a)!.settled?.txp).toBe(0);
  });
});
