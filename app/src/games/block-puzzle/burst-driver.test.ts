import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import idl from "@/lib/chain/idl/block_puzzle.json";
import type { ChainMatch } from "@/lib/chain/read";
import { BurstDriver, type BurstDriverDeps } from "./burst-driver";
import { ASSIGNED, SECS, blankTable, fixtureAssignment, fixtureKey } from "./live-fixtures";
import { TABLE_PHASE, type Table } from "./live-chain";
import { OPENER_EXTRA_MS } from "./live-driver";
import { UNBEGUN_NOTE } from "@/lib/chain/match-status";

const opener = fixtureKey(2);
const joiner = fixtureKey(3);
const matchKey = `${fixtureKey(7).toBase58()}-0`;

const activeMatch = (seat: 0 | 1): ChainMatch => ({ id: matchKey, status: "active", running: null, seat, backerSeat: null, deadline: 4_000_000_000, entry: 100, opponent: null }) as unknown as ChainMatch;

const seatedTable = (over: Partial<Table> = {}) => blankTable({ phase: TABLE_PHASE.assigned, seatsOpen: false, ...over });

/** A chain whose table the test moves by hand, and that records every step the driver sends. Its clock is `deviceAheadMs` behind the page's. */
function fakeChain(initial: Table, deviceAheadMs = 0) {
  let table = initial;
  let push: ((t: Table) => void) | null = null;
  const sent: { step: string; at: number }[] = [];
  let watches = 0;
  const rollupS = () => Math.floor((Date.now() - deviceAheadMs) / 1000);
  const record = (step: string) => async () => {
    sent.push({ step, at: Date.now() });
    return "sig";
  };
  const chain = {
    onTx: undefined,
    readAssignment: async () => fixtureAssignment({ startDeadline: 4_000_000_000 }),
    readTable: async () => table,
    teeConnection: async () => ({
      getAccountInfo: async () => {
        const data = Buffer.alloc(40);
        data.writeBigInt64LE(BigInt(rollupS()), 32);
        return { data };
      },
    }),
    readTableOnBase: async () => null,
    readOwnBoard: async () => null,
    currentSlot: async () => ASSIGNED + 5 * SECS,
    watchTable: async (_v: unknown, _a: unknown, cb: (t: Table) => void) => {
      watches++;
      push = cb;
      return () => undefined;
    },
    // As the program does it: refused once the rollup's clock is past the start window.
    beginMatch: async () => {
      const { startDeadline } = await chain.readAssignment();
      if (rollupS() > startDeadline) throw new Error(`begin_match failed\nProgram ${idl.address} failed: custom program error: ${idl.errors.find((e) => e.name === "StartWindowPassed")!.code}`);
      return record("beginMatch")();
    },
    seatPlayers: record("seatPlayers"),
    checkIn: record("checkIn"),
    requestSeed: record("requestSeed"),
    start: record("start"),
    close: record("close"),
    commitTable: record("commitTable"),
    finalize: record("finalize"),
    refundUntabled: record("refundUntabled"),
    refundUntabledIx: async () => {
      throw new Error("the sponsored path is not used here");
    },
  };
  return {
    chain: chain as unknown as BurstDriverDeps["chain"],
    sent,
    watchCount: () => watches,
    /** The rollup writes the table: the websocket pushes it. */
    move(next: Table) {
      table = next;
      push?.(next);
    },
  };
}

function driverFor(seat: 0 | 1, fake: ReturnType<typeof fakeChain>) {
  const who = seat === 0 ? opener : joiner;
  const signer = { publicKey: who, signTransaction: async (t: never) => t, signMessage: async () => new Uint8Array(64) };
  return new BurstDriver({ id: matchKey, signer: signer as never, accountKey: null, getToken: async () => null, chain: fake.chain, fetchMatch: async () => activeMatch(seat) });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("BurstDriver", () => {
  it("the joiner does a step anyone may do as soon as it sees the table, not after a wait for the keeper", async () => {
    const fake = fakeChain(seatedTable());
    const d = driverFor(1, fake);
    d.start();
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.sent.map((s) => s.step)).toEqual(["seatPlayers"]);
    d.stop();
  });

  it("the opener follows within two seconds when the joiner did not", async () => {
    const fake = fakeChain(seatedTable());
    const d = driverFor(0, fake);
    d.start();
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(OPENER_EXTRA_MS + 400);
    expect(fake.sent.map((s) => s.step)).toEqual(["seatPlayers"]);
    expect(fake.sent[0].at).toBeLessThanOrEqual(Date.now());
    d.stop();
  });

  it("acts on the websocket's push at once, without waiting for the next one-second tick", async () => {
    const fake = fakeChain(seatedTable({ seatsOpen: true, checkedIn: [true, true], phase: TABLE_PHASE.assigned }));
    const d = driverFor(1, fake);
    d.start();
    await vi.advanceTimersByTimeAsync(1_100);
    fake.sent.length = 0;
    // Half a second after a tick, the rollup writes: both checked in, seeding.
    await vi.advanceTimersByTimeAsync(500);
    const pushedAt = Date.now();
    fake.move(seatedTable({ seatsOpen: true, checkedIn: [true, true], phase: TABLE_PHASE.seeding, seedingSlot: ASSIGNED + 3 * SECS }));
    await vi.advanceTimersByTimeAsync(50);
    expect(fake.sent.map((s) => s.step)).toEqual(["requestSeed"]);
    expect(fake.sent[0].at - pushedAt).toBeLessThan(100);
    d.stop();
  });
});

describe("BurstDriver, restarting", () => {
  it("start after stop watches the table again (an effect re-run, StrictMode, Fast Refresh)", async () => {
    const fake = fakeChain(seatedTable());
    const d = driverFor(1, fake);
    d.start();
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.watchCount()).toBe(1);
    d.stop();
    d.start();
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.watchCount()).toBe(2);
    d.stop();
  });
});

describe("BurstDriver, reads", () => {
  it("a push that changes nothing the driver decides on (a score during the run) does not run it again", async () => {
    const running = blankTable({ phase: TABLE_PHASE.getReady, seatsOpen: true, checkedIn: [true, true], seedReady: true, startSlot: ASSIGNED + 1 * SECS });
    let reads = 0;
    const fake = fakeChain(running);
    const fetchMatch = async () => (reads++, activeMatch(1));
    const signer = { publicKey: joiner, signTransaction: async (t: never) => t, signMessage: async () => new Uint8Array(64) };
    const d = new BurstDriver({ id: matchKey, signer: signer as never, accountKey: null, getToken: async () => null, chain: fake.chain, fetchMatch });
    d.start();
    await vi.advanceTimersByTimeAsync(1_500);
    const before = reads;
    for (let i = 0; i < 20; i++) fake.move({ ...running, shownScore: [i, 0], shownMoves: [i, 0] });
    await vi.advanceTimersByTimeAsync(50);
    expect(reads).toBe(before);
    d.stop();
  });

  it("the second page to see the committed table waits for the first to finalize", async () => {
    const closed = blankTable({ phase: TABLE_PHASE.closed, seatsOpen: true, dirty: false, checkedIn: [true, true], startSlot: ASSIGNED });
    const committed = { ...closed, ring: [{ state: 2, tesoroMatch: closed.tesoroMatch, epoch: 4, outcome: 1, at: 1 }] };
    const sentBy = async (seat: 0 | 1) => {
      const fake = fakeChain(closed);
      let base: Table | null = null;
      (fake.chain as unknown as { readTableOnBase: () => Promise<Table | null> }).readTableOnBase = async () => base;
      const d = driverFor(seat, fake);
      d.start();
      await vi.advanceTimersByTimeAsync(2_000);
      base = committed as Table; // the commit lands on base while the rollup's table stays as it was
      const landedAt = Date.now();
      await vi.advanceTimersByTimeAsync(3_000);
      d.stop();
      return fake.sent.filter((s) => s.step === "finalize").map((s) => s.at - landedAt);
    };
    const [joinerAt] = await sentBy(1);
    const [openerAt] = await sentBy(0);
    expect(joinerAt).toBeLessThan(1_200);
    expect(openerAt).toBeGreaterThanOrEqual(1_200);
  });
});

describe("BurstDriver, a table that still holds the previous Match", () => {
  it("says the table is being cleared and keeps retrying the begin that only cleared it", async () => {
    const behind = blankTable({ phase: TABLE_PHASE.closed, epoch: 3, dirty: false });
    const fake = fakeChain(behind);
    const proposed: [string, string | undefined][] = [];
    const signer = { publicKey: joiner, signTransaction: async (t: never) => t, signMessage: async () => new Uint8Array(64) };
    const d = new BurstDriver({ id: matchKey, signer: signer as never, accountKey: null, getToken: async () => null, chain: fake.chain, fetchMatch: async () => activeMatch(1), onProposed: (s, n) => proposed.push([s, n]) });
    d.start();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(fake.sent.filter((s) => s.step === "beginMatch").length).toBeGreaterThanOrEqual(2);
    expect(proposed.at(-1)).toEqual(["setup", "Clearing the table, then starting your Match"]);
    d.stop();
  });
});

describe("BurstDriver, an idle table assigned at its own epoch", () => {
  // A table that was never used (or already reset) is assigned at its current epoch, and begin_match has not written the Match key yet.
  it("begins the Match: the idle table is the Match's table even though it does not name the Match yet", async () => {
    const idle = blankTable({ phase: TABLE_PHASE.idle, epoch: 4, tesoroMatch: fixtureKey(30) });
    const fake = fakeChain(idle);
    const d = driverFor(1, fake);
    d.start();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fake.sent.map((s) => s.step)).toContain("beginMatch");
    d.stop();
  });
});

describe("BurstDriver, waiting for a table", () => {
  it("looks for the Assignment twice a second, not once", async () => {
    const fake = fakeChain(seatedTable());
    let asks = 0;
    let assigned = false;
    (fake.chain as unknown as { readAssignment: () => Promise<unknown> }).readAssignment = async () => (asks++, assigned ? fixtureAssignment({ startDeadline: 4_000_000_000 }) : null);
    const d = driverFor(1, fake);
    d.start();
    await vi.advanceTimersByTimeAsync(2_000);
    assigned = true;
    asks = 0;
    await vi.advanceTimersByTimeAsync(700);
    expect(asks).toBeGreaterThanOrEqual(1);
    expect(fake.sent.map((s) => s.step)).toEqual(["seatPlayers"]);
    d.stop();
  });
});

describe("BurstDriver, the result", () => {
  const fixed = (running: "settling" | null): ChainMatch => ({ ...activeMatch(1), status: "settled", running, settled: { fee: 6, delta: 94, points: null } }) as unknown as ChainMatch;

  it("shows the result as soon as it is fixed, keeps reading while the chunks pay, and refreshes the Player's Gemas once, at the end", async () => {
    let state: ChainMatch | null = fixed("settling");
    let reads = 0;
    let refreshed = 0;
    const fake = fakeChain(seatedTable());
    const signer = { publicKey: joiner, signTransaction: async (t: never) => t, signMessage: async () => new Uint8Array(64) };
    const d = new BurstDriver({ id: matchKey, signer: signer as never, accountKey: null, getToken: async () => null, chain: fake.chain, fetchMatch: async () => (reads++, state), onSettled: () => void refreshed++ });
    d.start();
    await vi.advanceTimersByTimeAsync(300);
    expect(d.view.stage).toBe("settled");
    expect(refreshed).toBe(0);
    const before = reads;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads).toBeGreaterThan(before + 1);
    expect(d.view.stage).toBe("settled");
    state = fixed(null);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(refreshed).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(refreshed).toBe(1);
    d.stop();
  });

  it("an account that closed before the history has its row still ends the Match", async () => {
    let state: ChainMatch | null = fixed("settling");
    let refreshed = 0;
    const fake = fakeChain(seatedTable());
    const signer = { publicKey: joiner, signTransaction: async (t: never) => t, signMessage: async () => new Uint8Array(64) };
    const d = new BurstDriver({ id: matchKey, signer: signer as never, accountKey: null, getToken: async () => null, chain: fake.chain, fetchMatch: async () => state, onSettled: () => void refreshed++ });
    d.start();
    await vi.advanceTimersByTimeAsync(300);
    state = null;
    await vi.advanceTimersByTimeAsync(1_100);
    expect(d.view.stage).toBe("settled");
    expect(refreshed).toBe(1);
    d.stop();
  });
});

describe("BurstDriver, a page that missed the whole settle run", () => {
  it("ends on the result from the settlement receipt when the account closed unseen and the history cannot be read", async () => {
    let state: ChainMatch | null = { ...activeMatch(1), sides: [{}, {}] } as unknown as ChainMatch;
    let refreshed = 0;
    const fake = fakeChain(seatedTable());
    (fake.chain as unknown as { tesoro: unknown }).tesoro = { account: { settlementReceipt: { fetchNullable: async () => ({ receipt: { kind: { win: { winner: 0 } } } }) } } };
    const signer = { publicKey: joiner, signTransaction: async (t: never) => t, signMessage: async () => new Uint8Array(64) };
    const d = new BurstDriver({ id: matchKey, signer: signer as never, accountKey: null, getToken: async () => null, chain: fake.chain, fetchMatch: async () => state, onSettled: () => void refreshed++ });
    d.start();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(d.view.stage).not.toBe("settled");
    state = null; // closed while this page was not looking; /api/match has no row (no database)
    await vi.advanceTimersByTimeAsync(1_500);
    expect(d.view.stage).toBe("settled");
    expect(d.view.match?.status).toBe("settled");
    expect(d.view.match?.winner).toBe("opener");
    expect(refreshed).toBe(1);
    d.stop();
  });
});

describe("BurstDriver, a joined Match that never gets a table (ticket 58)", () => {
  it("sends the Game's refund once the five-minute wait is over, not before, and not again at once", async () => {
    const fake = fakeChain(seatedTable());
    (fake.chain as unknown as { readAssignment: () => Promise<unknown> }).readAssignment = async () => null;
    // Joined 290 s ago: tesoro_core's deadline is the join plus an hour.
    const m = { ...activeMatch(1), sides: [{}, {}], deadline: Math.floor(Date.now() / 1000) - 290 + 3_600 } as unknown as ChainMatch;
    const signer = { publicKey: joiner, signTransaction: async (t: never) => t, signMessage: async () => new Uint8Array(64) };
    const d = new BurstDriver({ id: matchKey, signer: signer as never, accountKey: null, getToken: async () => null, chain: fake.chain, fetchMatch: async () => m });
    d.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fake.sent.map((s) => s.step)).toEqual([]);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(fake.sent.map((s) => s.step)).toEqual(["refundUntabled"]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fake.sent.map((s) => s.step)).toEqual(["refundUntabled"]);
    d.stop();
  });

  it("does not send it for a Match nobody joined (its opener cancelled: that refund is already on its way)", async () => {
    const fake = fakeChain(seatedTable());
    (fake.chain as unknown as { readAssignment: () => Promise<unknown> }).readAssignment = async () => null;
    const m = { ...activeMatch(1), sides: [{}], deadline: Math.floor(Date.now() / 1000) - 400 + 3_600 } as unknown as ChainMatch;
    const signer = { publicKey: joiner, signTransaction: async (t: never) => t, signMessage: async () => new Uint8Array(64) };
    const d = new BurstDriver({ id: matchKey, signer: signer as never, accountKey: null, getToken: async () => null, chain: fake.chain, fetchMatch: async () => m });
    d.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fake.sent).toEqual([]);
    d.stop();
  });
});

describe("BurstDriver, an assigned Match that never began (ticket 59)", () => {
  const lateAssignment = () => fixtureAssignment({ startDeadline: Math.floor(Date.now() / 1000) - 60 });

  it("finalizes from base once its table has moved past the Match's epoch", async () => {
    // Two later Matches ran on the table: epoch 5 now, another Match's key, committed.
    const later = blankTable({ phase: TABLE_PHASE.closed, epoch: 5, tesoroMatch: fixtureKey(40), dirty: false });
    const fake = fakeChain(later);
    const chain = fake.chain as unknown as { readAssignment: () => Promise<unknown>; readTableOnBase: () => Promise<Table | null> };
    chain.readAssignment = async () => lateAssignment();
    chain.readTableOnBase = async () => later;
    const d = driverFor(1, fake);
    d.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fake.sent.map((s) => s.step)).toContain("finalize");
    d.stop();
  });

  it.each([60_000, -60_000])("begins inside the start window, and not after it, on a device %i ms ahead (ticket 64)", async (deviceAheadMs) => {
    for (const [leftS, begins] of [[10, true], [-10, false]] as const) {
      const fake = fakeChain(blankTable({ phase: TABLE_PHASE.closed, epoch: 3, dirty: false }), deviceAheadMs);
      const startDeadline = Math.floor((Date.now() - deviceAheadMs) / 1000) + leftS;
      Object.assign(fake.chain, { readAssignment: async () => fixtureAssignment({ epoch: 4, startDeadline }) });
      const d = driverFor(1, fake);
      d.start();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(fake.sent.some((s) => s.step === "beginMatch")).toBe(begins);
      expect(d.view.error).toBeNull();
      expect(d.view.note === UNBEGUN_NOTE).toBe(!begins);
      d.stop();
    }
  });

  it("says the Match never started while the table still holds the previous Match", async () => {
    const behind = blankTable({ phase: TABLE_PHASE.closed, epoch: 3, dirty: false });
    const fake = fakeChain(behind);
    (fake.chain as unknown as { readAssignment: () => Promise<unknown> }).readAssignment = async () => lateAssignment();
    const proposed: [string, string | undefined][] = [];
    const signer = { publicKey: joiner, signTransaction: async (t: never) => t, signMessage: async () => new Uint8Array(64) };
    const d = new BurstDriver({ id: matchKey, signer: signer as never, accountKey: null, getToken: async () => null, chain: fake.chain, fetchMatch: async () => activeMatch(1), onProposed: (s, n) => proposed.push([s, n]) });
    d.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fake.sent.map((s) => s.step)).not.toContain("beginMatch");
    expect(proposed.at(-1)).toEqual(["setup", UNBEGUN_NOTE]);
    d.stop();
  });
});
