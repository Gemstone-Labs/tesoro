import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { Connection } from "@solana/web3.js";
import idl from "../../lib/chain/idl/trading_duel.json";
import { ASSETS, DRAW, NO_WINNER, OUTCOME, PHASE, SLOT, STATUS, decodeAssignment, decodeBook, decodeDuel, decodeTable, slotOf, type Book, type Duel } from "./chain";
import { NO_PICK, newTrack, record } from "./grid";
import { NO_STAMPS, canFinalize, clockOffsetMs, gridInputs, mergePicks, seeStamp, settlePending } from "./matchView";

const key = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const blank = () => Array.from({ length: 12 }, () => NO_PICK);
const row = (over: Record<number, number>) => blank().map((v, c) => over[c] ?? v);

const duel = (over: Partial<Duel> = {}): Duel => ({
  address: key(1),
  epoch: 0,
  checkedIn: [true, true],
  seatsOpen: true,
  dirty: false,
  tesoroMatch: key(2),
  players: [key(3), key(4)],
  asset: ASSETS[0],
  status: STATUS.live,
  winner: NO_WINNER,
  startDeadline: 0,
  startsAt: 1000,
  gridAt: 1030,
  endsAt: 1150,
  anchor: 142_50000000n,
  step: 35_62500n,
  lastTick: 1000,
  track: record(newTrack(), 0, 142_50000000n),
  revealed: [blank(), blank()],
  scores: [0, 0],
  ...over,
});
const book = (seat: 0 | 1, picks: number[]): Book => ({ address: key(9), table: key(1), player: key(3 + seat), seat, picks, pickCount: picks.filter((p) => p !== NO_PICK).length });

describe("your picks", () => {
  it("come from your Book with unconfirmed picks laid over them", () => {
    const b = book(0, row({ 2: 5, 3: 4 }));
    expect(mergePicks(b, null, { 3: 6, 4: 1 })).toEqual(row({ 2: 5, 3: 6, 4: 1 }));
  });

  it("show a pending clear as no pick", () => {
    expect(mergePicks(book(0, row({ 2: 5 })), null, { 2: NO_PICK })).toEqual(blank());
  });

  it("fall back to what the Duel revealed when the Book cannot be read", () => {
    expect(mergePicks(null, row({ 0: 3 }), { 5: 2 })).toEqual(row({ 0: 3, 5: 2 }));
    expect(mergePicks(null, null, {})).toEqual(blank());
  });

  it("stop being pending once the Book shows them", () => {
    const b = book(1, row({ 3: 6 }));
    expect(settlePending({ 3: 6, 4: 1 }, b)).toEqual({ 4: 1 });
    expect(settlePending({ 3: 6 }, null)).toEqual({ 3: 6 });
  });
});

describe("the grid inputs by seat", () => {
  const d = duel({ revealed: [row({ 0: 4, 1: 5 }), row({ 0: 2, 1: 7 })], scores: [100, 300] });

  it("map the opponent to the other seat", () => {
    expect(gridInputs(d, 0, book(0, row({ 0: 4 })), {}).theirs).toEqual(row({ 0: 2, 1: 7 }));
    expect(gridInputs(d, 1, book(1, row({ 0: 2 })), {}).theirs).toEqual(row({ 0: 4, 1: 5 }));
  });

  it("have no result until the Match is over, then points you versus them", () => {
    expect(gridInputs(d, 1, null, {}).final).toBeNull();
    const over = duel({ ...d, status: STATUS.over, winner: 1 });
    expect(gridInputs(over, 1, null, {}).final).toEqual({ you: 300, them: 100 });
    expect(gridInputs(over, 0, null, {}).final).toEqual({ you: 100, them: 300 });
  });

  it("ignore unconfirmed picks once the Match is over", () => {
    const over = duel({ ...d, status: STATUS.over, winner: DRAW });
    expect(gridInputs(over, 0, null, { 9: 3 }).mine).toEqual(row({ 0: 4, 1: 5 }));
  });
});

describe("decoding accounts with the program IDL", () => {
  // The same construction as the app client, so field names come out as the app reads them.
  const coder = new Program(idl as unknown as Idl, new AnchorProvider(new Connection("http://localhost:8899"), {} as never, {})).coder.accounts;
  const bn = (n: number | bigint) => new BN(n.toString());
  const slot = (over: Record<string, unknown> = {}) => ({ state: 0, matchKey: PublicKey.default, epoch: bn(0), outcome: 0, at: bn(0), ...over });
  const rawTable = (over: Record<string, unknown> = {}) => ({
    bump: 255, generation: 0, index: 3, epoch: bn(7), phase: PHASE.live, seatsOpen: true, dirty: false,
    tesoroMatch: key(2), slot: 1, players: [key(3), key(4)], signers: [key(13), key(14)], asset: 1, startDeadline: bn(1), checkedIn: [true, true],
    startsAt: bn(1000), gridAt: bn(1030), endsAt: bn(1150), overAt: bn(0), anchor: bn(300000000000n), step: bn(60000000n), lastTick: bn(1001),
    track: { lo: Array.from({ length: 12 }, (_, c) => bn(c)), hi: Array.from({ length: 12 }, (_, c) => bn(c + 1)), seen: 0b101, last: bn(0), lastCol: -1 },
    revealed: [row({ 0: 3 }), row({ 0: 5 })], scores: [0, 100], winner: 255,
    ring: { slots: [slot(), slot({ state: SLOT.done, matchKey: key(2), epoch: bn(7), outcome: OUTCOME.win1, at: bn(1200) }), ...Array.from({ length: 6 }, () => slot())] },
    ...over,
  });
  const rawAssignment = { bump: 254, tesoroMatch: key(2), generation: 0, index: 3, epoch: bn(7), players: [key(3), key(4)], signers: [key(13), key(14)], asset: 1, startDeadline: bn(1300), payer: key(8) };
  const table = async (over: Record<string, unknown> = {}) => decodeTable(key(1), coder.decode("table", await coder.encode("table", rawTable(over))));
  const assignment = async () => decodeAssignment(key(5), coder.decode("assignment", await coder.encode("assignment", rawAssignment)));

  it("reads the Assignment", async () => {
    const a = await assignment();
    expect([a.generation, a.index, a.epoch, a.asset.symbol, a.startDeadline]).toEqual([0, 3, 7, "ETH", 1300]);
    expect(a.players[1].equals(key(4))).toBe(true);
  });

  it("reads the Duel off its table: bitmask to Track, no price yet, revealed picks by seat", async () => {
    const d = decodeDuel(await assignment(), await table())!;
    expect(d.asset.symbol).toBe("ETH");
    expect(d.status).toBe(STATUS.live);
    expect(d.startsAt).toBe(1000);
    expect(d.startDeadline).toBe(1300);
    expect(d.anchor).toBe(300000000000n);
    expect(d.track.seen.slice(0, 4)).toEqual([true, false, true, false]);
    expect(d.track.last).toBeNull();
    expect(d.track.lastCol).toBe(-1);
    expect(d.track.lo[3]).toBe(3n);
    expect(d.revealed[1][0]).toBe(5);
    expect(d.scores).toEqual([0, 100]);
  });

  it("maps the table's phase to the screens' status", async () => {
    const a = await assignment();
    const status = async (over: Record<string, unknown>) => decodeDuel(a, await table(over))!.status;
    expect(await status({ phase: PHASE.idle })).toBe(STATUS.created);
    expect(await status({ phase: PHASE.waiting })).toBe(STATUS.created);
    expect(await status({ phase: PHASE.over })).toBe(STATUS.over);
    // Over with no start: nobody checked in in time.
    expect(await status({ phase: PHASE.over, startsAt: bn(0), winner: DRAW })).toBe(STATUS.cancelled);
  });

  it("shows nothing of another Match or another epoch on the same table", async () => {
    const a = await assignment();
    expect(decodeDuel(a, await table({ epoch: bn(8) }))).toBeNull();
    expect(decodeDuel(a, await table({ tesoroMatch: key(9) }))).toBeNull();
  });

  it("finds a Match's ring slot by key and epoch", async () => {
    const t = await table();
    expect(slotOf(t, key(2), 7)?.outcome).toBe(OUTCOME.win1);
    expect(slotOf(t, key(2), 6)).toBeNull();
    expect(slotOf(t, key(9), 7)).toBeNull();
  });

  it("settles from base's copy only with a Done result, or after the table moved past the epoch", async () => {
    const a = await assignment();
    expect(canFinalize(await table(), a, 2000)).toBe(true);
    // The Match's slot is only Reserved: still running.
    const running = await table({ ring: { slots: [slot({ state: SLOT.reserved, matchKey: key(2), epoch: bn(7) }), ...Array.from({ length: 7 }, () => slot())] } });
    expect(canFinalize(running, a, 2000)).toBe(false);
    // No slot at the same epoch: a stale copy proves nothing.
    const none = await table({ ring: { slots: Array.from({ length: 8 }, () => slot()) } });
    expect(canFinalize(none, a, 2000)).toBe(false);
    // The table is past the epoch without the Match: a refund, after the start deadline.
    const past = await table({ epoch: bn(8), ring: { slots: Array.from({ length: 8 }, () => slot()) } });
    expect(canFinalize(past, a, 1300)).toBe(false);
    expect(canFinalize(past, a, 1301)).toBe(true);
  });

  it("reads a Book", async () => {
    const b = decodeBook(key(9), coder.decode("book", await coder.encode("book", { bump: 1, table: key(1), player: key(3), seat: 1, picks: row({ 2: 6 }), pickCount: 1 })));
    expect(b.seat).toBe(1);
    expect(b.picks).toEqual(row({ 2: 6 }));
    expect(b.pickCount).toBe(1);
  });
});

describe("the rollup clock", () => {
  it("is zero until something has been seen", () => {
    expect(clockOffsetMs([])).toBe(0);
  });

  /** A log that has read one stamp already, as a page has by the first tick it watches. */
  const watching = seeStamp(NO_STAMPS, { rollupS: 999, seenMs: 0 });

  it("is read from the freshest sighting and tolerates slow ones", () => {
    // The browser runs 3 s behind: stamps of 1000..1004 are seen at about 997..1001 (+ delays of 0.3 to 1.2 s).
    let s = watching;
    for (const [stamp, delay] of [[1000, 1200], [1001, 300], [1002, 900], [1003, 700]]) s = seeStamp(s, { rollupS: stamp, seenMs: (stamp - 3) * 1000 + delay });
    expect(clockOffsetMs(s.sightings)).toBeGreaterThan(2500);
    expect(clockOffsetMs(s.sightings)).toBeLessThan(3500);
  });

  it("keeps a window and ignores a stamp that is not newer", () => {
    let s = watching;
    for (let i = 0; i < 30; i++) s = seeStamp(s, { rollupS: 1000 + i, seenMs: (1000 + i) * 1000 + 400 });
    expect(s.sightings).toHaveLength(12);
    expect(seeStamp(s, { rollupS: 1029, seenMs: 0 })).toBe(s);
    expect(seeStamp(s, { rollupS: 1010, seenMs: 0 })).toBe(s);
  });

  it("takes no time from the first stamp it reads: 0 before the first tick, or old while the feed is stalled (ticket 64)", () => {
    for (const rollupS of [0, 1_000]) {
      const first = seeStamp(NO_STAMPS, { rollupS, seenMs: 1_040_000 });
      expect(first.sightings).toEqual([]);
      expect(seeStamp(first, { rollupS: 1_041, seenMs: 1_041_200 }).sightings).toHaveLength(1);
    }
  });

  it("follows a device a minute off", () => {
    expect(clockOffsetMs([{ rollupS: 1_000, seenMs: 1_060_000 }])).toBe(-59_500);
    expect(clockOffsetMs([{ rollupS: 1_000, seenMs: 940_000 }])).toBe(60_500);
  });
});
