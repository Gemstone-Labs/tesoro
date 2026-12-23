import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { chainMatchFromPage, outcomeOfKind, toChainMatch, type ChainMatch, type ClosedOutcome } from "@/lib/chain/read";
import type { MatchPage } from "@/server/history/reads";
import { BLOCK_PUZZLE_PROGRAM_ID } from "@/games/block-puzzle/chain";
import { SpectateView } from "./MatchSpectate";
import { keepsReading, laterRead, readSpectated, spectateHeadline, spectateLine, spectatePrize, spectateState, stateOf, winSeatOf, type Spectated } from "./spectate-state";

/**
 * A $5 public Block Burst Match on the paid-entry core, seen by someone who is in neither seat: Ana opened it, Ben joined at
 * JOINED_AT. The account is built through the app's own coder, so it reads exactly as a chain read does.
 */
const coder = new Program(coreIdl as unknown as Idl, new AnchorProvider(new Connection("http://localhost:8899"), {} as never, {})).coder.accounts;
const JOINED_AT = 1_795_741_718;
const [ana, ben] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
const arr = (k: PublicKey) => Array.from(k.toBytes());
const party = (p: PublicKey) => ({ player: arr(p), signer: arr(p), limitFrom: new BN(0) });

async function match(over: { stage?: object; kind?: object | null; b?: boolean; private?: boolean } = {}): Promise<ChainMatch> {
  const joined = over.b ?? true;
  const inner = {
    id: { opener: arr(ana), n: new BN(26) },
    meta: { private: over.private ?? false, asset: 0 },
    game: arr(BLOCK_PUZZLE_PROGRAM_ID),
    settleAuthority: arr(Keypair.generate().publicKey),
    deploySlot: new BN(1),
    entry: new BN(5_000_000),
    openedAt: new BN(JOINED_AT - 5),
    deadline: new BN((joined ? JOINED_AT : JOINED_AT - 5) + 3_600),
    deadlineAbs: new BN(JOINED_AT + 600_000),
    a: party(ana),
    b: joined ? party(ben) : null,
    pairedAt: new BN(joined ? JOINED_AT : 0),
    tournament: new BN(joined && !over.private ? 1 : 0),
    stage: over.stage ?? { active: {} },
    kind: over.kind ?? null,
  };
  const raw = await coder.decode("matchState", await coder.encode("matchState", { bump: 255, rulesVersion: 2, inner, listingEpoch: 0, payer: ana, opponent: null }));
  return toChainMatch(raw, null, null);
}

const open = await match({ stage: { open: {} }, b: false });
const waiting = await match();
const refunded = await match({ stage: { closed: {} }, kind: { byGame: {} } });
const won = await match({ stage: { closed: {} }, kind: { win: { winner: 1 } } });
const privateWaiting = await match({ private: true });
const privateWon = await match({ private: true, stage: { closed: {} }, kind: { win: { winner: 1 } } });
const drawn = await match({ stage: { closed: {} }, kind: { draw: {} } });
/** The history's page for the Match once its account is closed and before its result is written. */
const lagging = chainMatchFromPage({ id: waiting.id, game: "block-puzzle", entry: 5, status: "seen", kind: null, challenge: false, asset: 0, openedAt: waiting.openedAt, settledAt: null, sides: [{ player: ana.toBase58(), funder: ana.toBase58() }, { player: ben.toBase58(), funder: ben.toBase58() }], winnerSide: null, winner: null, loser: null, points: null, season: null, fees: { platform: 0, studio: 0, leaderboard: 0 }, chunks: 0, scores: null, parties: [] }, null)!;

const view = (m: ChainMatch, tabled = false, at = (JOINED_AT + 60) * 1000) => renderToStaticMarkup(<SpectateView seen={{ m, tabled, at }} />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("what a spectator's Match page says, from the Match's stage and its table", () => {
  it("maps every stage: waiting for an opponent, waiting for a table, in play, refunded, won", () => {
    expect(waiting).toMatchObject({ game: "block-puzzle", entry: 5, status: "active", running: null, challenge: false });
    expect(spectateState(open, false)).toBe("open");
    expect(spectateState(waiting, false)).toBe("table");
    expect(spectateState(waiting, true)).toBe("live");
    expect(spectateState(refunded, false)).toBe("refunded");
    expect(spectateState(won, true)).toBe("settled");
    expect(spectateState(drawn, true)).toBe("settled");

    expect(spectateHeadline("open", null)).toBe("Waiting for an opponent");
    expect(spectateHeadline("table", null)).toBe("Waiting for a table");
    expect(spectateHeadline("live", null)).toBe("In play");
    expect(spectateHeadline("refunded", null)).toBe("Refunded");
    expect(spectateHeadline("settled", "Ana")).toBe("Ana won");
    expect(spectateHeadline("settled", null)).toBe("Draw");
  });

  it("says Waiting for a table until the Game assigns one, then In play", () => {
    const before = text(view(waiting, false));
    expect(before).toContain("Waiting for a table");
    expect(before).not.toContain("In play");
    expect(before).toMatch(/If none opens by .+, both entries come back\./);
    const late = text(view(waiting, false, (JOINED_AT + 301) * 1000));
    expect(late).toContain("Waiting for a table");
    expect(late).toContain("No table opened in time. Both entries are on their way back.");
    const after = text(view(waiting, true));
    expect(after).toContain("In play");
    expect(after).not.toContain("Waiting for a table");
    expect(after).toContain("Runs stay hidden until it settles.");
  });
});

describe("what a win is worth, as a spectator sees it", () => {
  it("is 100 TXP per Gema entered in a public Match, and both entries in a private one", () => {
    expect(spectatePrize(waiting)).toBe("500 TXP");
    expect(spectatePrize(privateWaiting)).toBe("10 Gemas");
    expect(text(view(waiting, true))).toContain("On a win 500 TXP");
    expect(text(view(privateWaiting, true))).toContain("On a win 10 Gemas");
  });

  it("shows the winner's TXP on a public win: the entries went into the Tournament's prize draw", () => {
    const page = text(view(won, true));
    expect(page).toMatch(/\S+ won/);
    expect(page).toContain("Winner gains +500 TXP");
    expect(page).toContain("Both entries burned; the TXP counts in this Tournament's prize draw");
    expect(page).not.toMatch(/Fee|Pot/);
  });

  it("shows the opponent's entry on a private win, and no TXP", () => {
    const page = text(view(privateWon, true));
    expect(page).toContain("Winner gains +5 Gemas");
    expect(page).toContain("Private: winner takes both entries, no TXP");
    expect(page).not.toMatch(/Fee|Pot|\d TXP/);
  });

  it("never mentions a Fee: not while it is pending, not after a refund or a draw", () => {
    for (const [m, tabled] of [[open, false], [waiting, false], [waiting, true], [refunded, false], [drawn, true]] as const) expect(text(view(m, tabled))).not.toMatch(/Fee|Pot/);
    expect(text(view(drawn, true))).toContain("Draw");
  });

  it("reads the win from the history for a closed Match", () => {
    const a = Keypair.generate().publicKey.toBase58();
    const b = Keypair.generate().publicKey.toBase58();
    const page: MatchPage = {
      id: `${a}-9`, game: "block-puzzle", entry: 5, status: "settled", kind: 0, challenge: false, asset: 0, openedAt: 1_791_200_000_000, settledAt: 1_791_200_900_000,
      sides: [{ player: a, funder: a }, { player: b, funder: b }], winnerSide: 1, winner: b, loser: a, points: 500, season: 1,
      fees: { platform: 0, studio: 0, leaderboard: 0 }, chunks: 0, scores: [200, 410], parties: [],
    };
    const win = chainMatchFromPage(page, null)!;
    expect(text(view(win, false))).toContain("Winner gains +500 TXP");
    const privateWin = chainMatchFromPage({ ...page, challenge: true, points: null }, null)!;
    expect(text(view(privateWin, false))).toContain("Winner gains +5 Gemas");
  });
});

describe("a spectator who keeps the page open", () => {
  /** Plays a list of chain reads through the page's poll and returns the headline after each one. */
  async function watch(reads: { m: ChainMatch | null | "fails"; tabled?: boolean | "fails"; playedBy?: number; how?: ClosedOutcome }[]): Promise<string[]> {
    let seen: Spectated | null | undefined;
    const out: string[] = [];
    for (const [i, r] of reads.entries()) {
      // As the page does: once a table was seen, the Assignment is not read again.
      const next = await readSpectated("id", {
        fetchMatch: async () => {
          if (r.m === "fails") throw new Error("read failed");
          return r.m;
        },
        table: async () => {
          if (r.tabled === "fails") throw new Error("read failed");
          return r.tabled ? { playedBy: r.playedBy ?? null } : null;
        },
        outcome: async () => r.how ?? null,
        now: () => (JOINED_AT + i * 5) * 1000,
      }, seen);
      seen = laterRead(seen, next);
      out.push(seen ? spectateHeadline(stateOf(seen), seen.m && winSeatOf(seen) !== null ? "Ben" : null, seen.closed) : seen === null ? "Match not found" : "Loading");
    }
    return out;
  }

  it("follows an untabled refund through every transition", async () => {
    expect(await watch([{ m: open }, { m: waiting }, { m: waiting }, { m: refunded }])).toEqual([
      "Waiting for an opponent", "Waiting for a table", "Waiting for a table", "Refunded",
    ]);
  });

  it("follows a played Match: table, in play, won", async () => {
    expect(await watch([{ m: waiting }, { m: waiting, tabled: true }, { m: won, tabled: true }])).toEqual([
      "Waiting for a table", "In play", "Ben won",
    ]);
  });

  // The second sponsored QA Match of 2026-11-27 (7k1s…BmN3-29): joined and assigned at 12:49:13, its table never began it.
  it("an assigned Match still Active after its table's Match must be over is Delayed, not In play", async () => {
    // Reads are 5 s apart from the join; this table's Match is over 12 s after it.
    expect(await watch([{ m: waiting, tabled: true, playedBy: JOINED_AT + 12 }, { m: waiting }, { m: waiting }, { m: waiting }, { m: refunded }])).toEqual([
      "In play", "In play", "In play", "Delayed", "Refunded",
    ]);
    const late: Spectated = { m: waiting, tabled: true, playedBy: JOINED_AT + 12, at: (JOINED_AT + 600) * 1000 };
    expect(stateOf(late)).toBe("delayed");
    expect(keepsReading(late)).toBe(true);
    const page = text(renderToStaticMarkup(<SpectateView seen={late} />));
    expect(page).toContain("Delayed");
    expect(page).toMatch(/This Match should have finished by now\. The entries are safe: if it does not settle, both come back by .+\./);
    expect(page).not.toContain("In play");
    // Past the refund deadline of the Match itself, whatever the Game.
    expect(stateOf({ m: waiting, tabled: true, at: (waiting.deadline + 1) * 1000 })).toBe("delayed");
    expect(stateOf({ m: waiting, tabled: true, at: (waiting.deadline - 1) * 1000 })).toBe("live");
  });

  it("stays In play once a table was seen, without reading the Assignment again", async () => {
    expect(await watch([{ m: waiting, tabled: true }, { m: waiting, tabled: "fails" }, { m: waiting, tabled: false }])).toEqual(["In play", "In play", "In play"]);
  });

  it("keeps what it showed when a read fails or the closed Match is not in the history yet", async () => {
    // The Match account is closed a moment before the history has its result: a read then finds nothing, or a page without a result.
    expect(await watch([{ m: waiting, tabled: true }, { m: "fails" }, { m: waiting, tabled: "fails" }, { m: null }, { m: lagging }, { m: lagging }, { m: refunded }])).toEqual([
      "In play", "In play", "In play", "In play", "Match over", "Match over", "Refunded",
    ]);
  });

  it("does not guess on a fresh link: no headline until the Match and its table are both read", async () => {
    expect(await watch([{ m: "fails" }, { m: waiting, tabled: "fails" }, { m: waiting }])).toEqual(["Loading", "Loading", "Waiting for a table"]);
    expect(await watch([{ m: null }])).toEqual(["Match not found"]);
    expect(keepsReading(null)).toBe(false);
  });

  it("a fresh link to a Match that is closed but not in the history yet says it is over, and keeps reading for the result", async () => {
    expect(await watch([{ m: lagging }, { m: lagging }, { m: refunded }])).toEqual(["Match over", "Match over", "Refunded"]);
    const seen = (await readSpectated("id", { fetchMatch: async () => lagging, table: async () => ({ playedBy: null }), outcome: async () => null, now: () => 0 }))!;
    expect(stateOf(seen)).toBe("over");
    expect(keepsReading(seen)).toBe(true);
    const page = text(renderToStaticMarkup(<SpectateView seen={seen} />));
    expect(page).toContain("The amounts are still being recorded");
    expect(page).not.toMatch(/In play|On a win|Winner gains/);
  });

  // The sponsored QA Match of 2026-11-27 (7k1s…BmN3-28): closed on the chain at 12:40:39, in the history at about 12:45:15.
  it("names the winner from the chain's receipt when the Match closes before the page saw it settle", async () => {
    expect(await watch([{ m: waiting, tabled: true }, { m: null, how: "opener" }, { m: null, how: "opener" }, { m: won }])).toEqual(["In play", "Ben won", "Ben won", "Ben won"]);
    expect(await watch([{ m: waiting, tabled: true }, { m: null, how: "refund" }, { m: refunded }])).toEqual(["In play", "Refunded", "Refunded"]);
    const seen = (await readSpectated("id", { fetchMatch: async () => null, table: async () => ({ playedBy: null }), outcome: async () => "joiner", now: () => 0 }, { m: waiting, tabled: true, at: 0 }))!;
    expect(seen).toMatchObject({ closed: "joiner", tabled: true });
    expect(winSeatOf(seen)).toBe(1);
    expect(keepsReading(seen)).toBe(true);
    const page = text(renderToStaticMarkup(<SpectateView seen={seen} />));
    expect(page).toMatch(/\S+ won/);
    expect(page).toContain("The amounts are still being recorded");
    expect(page).not.toMatch(/In play|On a win|Winner gains/);
  });

  it("a fresh link to a Match that just closed says it is over, not that it does not exist, and keeps reading", async () => {
    expect(await watch([{ m: null, how: "joiner" }, { m: null, how: "joiner" }, { m: won }])).toEqual(["Match over", "Match over", "Ben won"]);
    expect(await watch([{ m: null, how: "refund" }, { m: refunded }])).toEqual(["Refunded", "Refunded"]);
    const seen = (await readSpectated("id", { fetchMatch: async () => null, table: async () => ({ playedBy: null }), outcome: async () => "joiner", now: () => 0 }))!;
    expect(seen.m).toBeNull();
    expect(keepsReading(seen)).toBe(true);
    const page = text(renderToStaticMarkup(<SpectateView seen={seen} />));
    expect(page).toContain("Match over");
    expect(page).toContain("The Players and the amounts are still being recorded");
    expect(page).not.toContain("Match not found");
  });

  it("reads the outcome off a receipt's run kind", () => {
    expect([{ win: { winner: 0 } }, { win: { winner: 1 } }, { draw: {} }, { noShow: {} }, { cancelled: {} }, { abandoned: {} }, { gameUpgraded: {} }, { byGame: {} }].map(outcomeOfKind)).toEqual(["opener", "joiner", "draw", "refund", "refund", "refund", "refund", "refund"]);
  });

  it("reads again until the Match is refunded or settled, and not after", () => {
    const at = (m: ChainMatch, tabled = true): Spectated => ({ m, tabled, at: 0 });
    expect([undefined, at(open, false), at(waiting, false), at(waiting), at(lagging)].map(keepsReading)).toEqual([true, true, true, true, true]);
    expect([null, at(refunded), at(won)].map(keepsReading)).toEqual([false, false, false]);
  });
});

describe("a draw as a spectator reads it while it settles", () => {
  it("says both entries are on their way back, not that a result is being recorded", () => {
    const sides = [{ player: "a", funder: "a", shareBps: 0 }, { player: "b", funder: "b", shareBps: 0 }] as ChainMatch["sides"];
    expect(spectateLine({ deadline: 0, sides, winner: "draw" }, "settling", 0, "")).toContain("both entries are on their way back");
    expect(spectateLine({ deadline: 0, sides, winner: "opener" }, "settling", 0, "")).toContain("is being recorded");
  });
});
