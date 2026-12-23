import { readFileSync } from "node:fs";
import { AnchorProvider, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import idl from "@/lib/chain/idl/holdem.json";
import { decodeAssignment, decodeTable } from "./chain";
import { tableKey, useHoldemMatch } from "./useHoldemMatch";
import { REVEAL_RETRY_MS } from "./reveal";

const mocks = vi.hoisted(() => ({ effects: [] as (() => void | (() => void))[], fetchMatch: vi.fn(), getHoldem: vi.fn(), finishMatchFree: vi.fn(), setState: vi.fn() }));
/** What each state update the hook made would change in a view, in order. */
function patches(): Record<string, unknown>[] {
  const base = { sigs: [], error: null, commit: null, table: null };
  return mocks.setState.mock.calls.map(([f]) => {
    const next = typeof f === "function" ? f(base) : f;
    return Object.fromEntries(Object.entries(next as object).filter(([k, v]) => (base as Record<string, unknown>)[k] !== v));
  });
}
// Drive the real hook's first polling step without a browser or a network connection.
vi.mock("react", () => ({
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, mocks.setState],
  useEffect: (effect: () => void | (() => void)) => mocks.effects.push(effect),
}));
vi.mock("@/lib/auth/context", () => ({ useAuth: () => ({ getAccessToken: async () => null }) }));
vi.mock("@/lib/chain/client", () => ({ getHoldem: mocks.getHoldem }));
vi.mock("@/lib/chain/read", () => ({ fetchMatch: mocks.fetchMatch }));
vi.mock("@/lib/chain/finish-match-client", async (original) => ({ ...(await original<object>()), finishMatchFree: mocks.finishMatchFree }));

const fixture = JSON.parse(readFileSync(new URL("../../../../keeper/fixtures/holdem-layouts.json", import.meta.url), "utf8"));
const coder = new Program(idl as unknown as Idl, new AnchorProvider(new Connection("http://127.0.0.1:1"), {} as never, {})).coder.accounts;
const key = new PublicKey(new Uint8Array(32).fill(1));
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  mocks.effects.length = 0;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Hold'em Match startup", () => {
  it("begins an assigned idle table before it has a Match key", async () => {
    vi.useFakeTimers();
    const table = decodeTable(key, coder.decode("table", Buffer.from(fixture.idle_table, "hex")));
    const assignment = { ...decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex"))), generation: table.generation, index: table.index, epoch: table.epoch, startDeadline: Date.now() / 1000 + 60 };
    const beginMatch = vi.fn().mockResolvedValue("started");
    const readTableOnBase = vi.fn().mockResolvedValue(table);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable: vi.fn().mockResolvedValue(table), readTableOnBase, beginMatch });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(beginMatch).toHaveBeenCalledWith(expect.objectContaining({ publicKey: key }), assignment, table);
    expect(readTableOnBase).not.toHaveBeenCalled();
  });

  it("begins a table whose previous Match settled, passing the table so its receipts are named; an early refusal is quietly retried", async () => {
    vi.useFakeTimers();
    const table = decodeTable(key, coder.decode("table", Buffer.from(fixture.idle_table, "hex")));
    const decoded = decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex")));
    const assignment = { ...decoded, generation: table.generation, index: table.index, epoch: table.epoch + 1, startDeadline: Date.now() / 1000 + 60 };
    const beginMatch = vi.fn().mockRejectedValue(new Error("ResetTooEarly"));
    const readTableOnBase = vi.fn().mockResolvedValue(table);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable: vi.fn().mockResolvedValue(table), readTableOnBase, beginMatch });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(beginMatch).toHaveBeenCalledWith(expect.objectContaining({ publicKey: key }), assignment, table);
    expect(readTableOnBase).not.toHaveBeenCalled();
  });
});

describe("Hold'em, a joined Match no table was assigned to (ticket 58)", () => {
  it("refunds it through the Game once the five-minute wait is over", async () => {
    vi.useFakeTimers();
    const refundUntabled = vi.fn().mockResolvedValue("refund-sig");
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(null), refundUntabled, refundUntabledIx: vi.fn() });
    // Joined 301 s ago.
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, sides: [{}, {}], deadline: Date.now() / 1000 - 301 + 3_600 });
    useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(refundUntabled).toHaveBeenCalledTimes(1);
  });
});

describe("Hold'em timeout claim", () => {
  async function liveTable(over: Record<string, unknown>) {
    vi.useFakeTimers();
    const idle = decodeTable(key, coder.decode("table", Buffer.from(fixture.idle_table, "hex")));
    const table = { ...idle, status: 1, tablePhase: 2, phase: 2, toAct: 0, deadline: Date.now() / 1000 - 10, ...over };
    const assignment = { ...decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex"))), generation: table.generation, index: table.index, epoch: table.epoch, tesoroMatch: table.tesoroMatch };
    return { table, assignment };
  }
  function useDrivenMatch() {
    useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
  }

  it("claims once when the opponent's clock has run out, not on every tick", async () => {
    const { table, assignment } = await liveTable({ toAct: 0 });
    const claimTimeout = vi.fn().mockResolvedValue("sig");
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable: vi.fn().mockResolvedValue(table), claimTimeout });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    useDrivenMatch();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(claimTimeout).toHaveBeenCalledTimes(1);
    // the claim names the clock the page saw, so the program refuses it if that clock has moved on
    expect(claimTimeout).toHaveBeenCalledWith(expect.objectContaining({ publicKey: key }), assignment, table.deadline);
  });

  it("the Claim button reads the table and names the clock it shows", async () => {
    const { table, assignment } = await liveTable({ toAct: 0 });
    const claimTimeout = vi.fn().mockResolvedValue("sig");
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable: vi.fn().mockResolvedValue(table), claimTimeout });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    const hook = useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    await hook.tick();
    claimTimeout.mockClear();
    await hook.claimTimeout();
    expect(claimTimeout).toHaveBeenCalledWith(expect.objectContaining({ publicKey: key }), assignment, table.deadline);
  });

  it("the Claim button never claims the Player's own turn: the opponent moved and the Player's own clock ran out while the page showed the old turn", async () => {
    // Ana (seat 1) sees Ben's (seat 0) turn expired. Ben has moved; Ana's page is stale and her own 30 s have run out too.
    const { table, assignment } = await liveTable({ toAct: 0 });
    const anasExpiredTurn = { ...table, toAct: 1, deadline: Date.now() / 1000 - 5 };
    const claimTimeout = vi.fn().mockResolvedValue("sig");
    const readTable = vi.fn().mockResolvedValueOnce(table).mockResolvedValue(anasExpiredTurn);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable, claimTimeout });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    const hook = useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    await hook.tick();
    claimTimeout.mockClear();
    await hook.claimTimeout();
    expect(claimTimeout).not.toHaveBeenCalled();
  });

  it("does not claim when the opponent moved in the last moment", async () => {
    const { table, assignment } = await liveTable({ toAct: 0 });
    const moved = { ...table, deadline: Date.now() / 1000 + 25 };
    const claimTimeout = vi.fn().mockResolvedValue("sig");
    const readTable = vi.fn().mockResolvedValueOnce(table).mockResolvedValue(moved);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable, claimTimeout });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    useDrivenMatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(readTable).toHaveBeenCalledTimes(2);
    expect(claimTimeout).not.toHaveBeenCalled();
  });
});

describe("Hold'em, a closed street waiting for its reveal", () => {
  function closedTable(over: Record<string, unknown> = {}) {
    vi.useFakeTimers();
    const idle = decodeTable(key, coder.decode("table", Buffer.from(fixture.idle_table, "hex")));
    // The opponent (seat 0) called an hour ago and nobody has sent the reveal: its old deadline is long past.
    const table = { ...idle, status: 1, tablePhase: 2, phase: 2, toAct: 0, deadline: Date.now() / 1000 - 3_600, revealOwed: true, closedSlot: 500, ...over };
    const assignment = { ...decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex"))), generation: table.generation, index: table.index, epoch: table.epoch, tesoroMatch: table.tesoroMatch };
    return { table, assignment, shownNext: { ...table, revealOwed: false, phase: 3, toAct: 1, deadline: Date.now() / 1000 + 30 } };
  }
  function useDrivenMatch() {
    useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
  }
  const tooSoon = () => new Error('reveal failed sig: {"InstructionError":[1,{"Custom":6048}]}\nProgram log: AnchorError thrown in programs/holdem/src/engine.rs:148. Error Code: RevealTooSoon. Error Number: 6048.');

  it("sends the reveal and never a timeout claim, though the old deadline is an hour past", async () => {
    const { table, assignment, shownNext } = closedTable();
    const reveal = vi.fn().mockResolvedValue("sig");
    const claimTimeout = vi.fn().mockResolvedValue("sig");
    const readTable = vi.fn().mockResolvedValueOnce(table).mockResolvedValue(shownNext);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable, reveal, claimTimeout });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    useDrivenMatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ publicKey: key }), assignment);
    expect(claimTimeout).not.toHaveBeenCalled();
  });

  it("sends the reveal again by itself when it landed in the slot the street closed in", async () => {
    const { table, assignment, shownNext } = closedTable();
    const reveal = vi.fn().mockRejectedValueOnce(tooSoon()).mockRejectedValueOnce(tooSoon()).mockResolvedValue("sig");
    const readTable = vi.fn().mockResolvedValueOnce(table).mockResolvedValue(shownNext);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable, reveal, claimTimeout: vi.fn() });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    useDrivenMatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(reveal).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * REVEAL_RETRY_MS);
    // three sends inside one driver step, well before the next tick (1.5 s) or poll (1 s)
    expect(reveal).toHaveBeenCalledTimes(3);
  });

  it("a decision is done when the table shows it: a reveal whose confirmation hangs does not hold the controls", async () => {
    // Ben checks and closes the street. Ana's reveal lands first and the flop is Ben's turn; Ben's own reveal never confirms.
    const { table, assignment, shownNext } = closedTable();
    const open = { ...table, revealOwed: false, closedSlot: 0, toAct: 1, deadline: Date.now() / 1000 + 30 };
    const reveal = vi.fn(() => new Promise<string>(() => {}));
    const act = vi.fn().mockResolvedValue("sig");
    const readTable = vi.fn().mockResolvedValueOnce(open).mockResolvedValueOnce(table).mockResolvedValue(shownNext);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable, reveal, act, claimTimeout: vi.fn() });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    const hook = useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    await hook.tick();
    let done = false;
    void hook.act({ check: {} }, "check").then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(act).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(done, "the decision's busy state is released while the reveal is still pending").toBe(true);
    // the busy flag was set and cleared again
    const busy = patches().filter((x) => "busy" in x).map((x) => x.busy);
    expect(busy).toEqual(["check", null]);
  });

  it("the fast reader starts the reveal when the driver is held up by a slow base-layer read", async () => {
    // Ana called and closed her page. Ben's driver waits on the base layer; his reader sees the closed street.
    const { table, assignment, shownNext } = closedTable();
    const open = { ...table, revealOwed: false, closedSlot: 0, toAct: 0, deadline: Date.now() / 1000 + 30 };
    const reveal = vi.fn().mockResolvedValue("sig");
    const readTable = vi.fn().mockResolvedValueOnce(open).mockResolvedValueOnce(table).mockResolvedValue(shownNext);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable, reveal, readOwnHole: vi.fn().mockResolvedValue(null), claimTimeout: vi.fn() });
    mocks.fetchMatch.mockResolvedValueOnce({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 }).mockReturnValue(new Promise(() => {}));
    useDrivenMatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(reveal).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.fetchMatch).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it("the driver, the reader and the decision share one reveal for a closed street", async () => {
    const { table, assignment } = closedTable();
    const reveal = vi.fn(() => new Promise<string>(() => {}));
    const act = vi.fn().mockResolvedValue("sig");
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable: vi.fn().mockResolvedValue(table), reveal, act, readOwnHole: vi.fn().mockResolvedValue(null), claimTimeout: vi.fn() });
    mocks.fetchMatch.mockResolvedValue({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 });
    const hook = useLiveMatch();
    await vi.advanceTimersByTimeAsync(5_000);
    // the decision's own path (the read after it sees the closed street) asks for the same reveal
    await hook.act({ check: {} }, "check");
    expect(act).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  /** The hook with its driver and reader running, as on the page. */
  function useLiveMatch() {
    const hook = useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    return hook;
  }
  const tablesShown = () =>
    patches()
      .filter((x) => "table" in x && x.table)
      .map((x) => x.table);

  it("settlement is final: a rollup read that answers after the settled board is shown does not replace it", async () => {
    // The reader asked the rollup while the Match was live; its answer comes back after the driver has shown the settled board.
    const { table, assignment } = closedTable({ revealOwed: false, closedSlot: 0, deadline: Date.now() / 1000 + 30 });
    const finalBoard = { ...table, status: 2, tablePhase: 3, phase: 5, winner: 1 };
    let answerLate!: (t: unknown) => void;
    const readTable = vi
      .fn()
      .mockResolvedValueOnce(table)
      .mockReturnValueOnce(new Promise((r) => (answerLate = r)))
      .mockResolvedValue(table);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable, readTableOnBase: vi.fn().mockResolvedValue(finalBoard), readOwnHole: vi.fn().mockResolvedValue(null), claimTimeout: vi.fn() });
    mocks.fetchMatch.mockResolvedValueOnce({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 }).mockResolvedValue({ status: "settled", seat: 1, deadline: Date.now() / 1000 + 600 });
    mocks.finishMatchFree.mockResolvedValue({ done: true });
    const hook = useLiveMatch();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(readTable).toHaveBeenCalledTimes(2);
    await hook.tick();
    expect(tablesShown().at(-1)).toBe(finalBoard);
    // the live read from before the settlement arrives now, taken at a later rollup slot than anything shown
    answerLate({ ...table, phase: 3, readSlot: 99 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tablesShown().at(-1)).toBe(finalBoard);
  });

  it("a settled Match whose final base read fails is read again until the final board is shown", async () => {
    const { table, assignment } = closedTable({ revealOwed: false, closedSlot: 0, deadline: Date.now() / 1000 + 30 });
    const finalBoard = { ...table, status: 2, tablePhase: 3, phase: 5, winner: 1 };
    const readTableOnBase = vi.fn().mockRejectedValueOnce(new Error("fetch failed")).mockResolvedValue(finalBoard);
    mocks.finishMatchFree.mockResolvedValue({ done: true });
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable: vi.fn().mockResolvedValue(table), readTableOnBase, claimTimeout: vi.fn() });
    mocks.fetchMatch.mockResolvedValueOnce({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 }).mockResolvedValue({ status: "settled", seat: 1, deadline: Date.now() / 1000 + 600 });
    const hook = useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    await hook.tick();
    await hook.tick(); // settled; base does not answer
    expect(tablesShown().at(-1)).toBe(table);
    await hook.tick();
    expect(readTableOnBase).toHaveBeenCalledTimes(2);
    expect(tablesShown().at(-1)).toBe(finalBoard);
    await hook.tick();
    expect(readTableOnBase).toHaveBeenCalledTimes(2);
  });

  it("settlement is final: cards still waiting out the pause are dropped when the settled board is shown", async () => {
    const { table, assignment, shownNext } = closedTable();
    const finalBoard = { ...table, status: 2, tablePhase: 3, phase: 5, winner: 1, revealOwed: false };
    const readTable = vi.fn().mockResolvedValueOnce(table).mockResolvedValue(shownNext);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable, readTableOnBase: vi.fn().mockResolvedValue(finalBoard), reveal: vi.fn(() => new Promise(() => {})), claimTimeout: vi.fn() });
    mocks.fetchMatch
      .mockResolvedValueOnce({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 })
      .mockResolvedValueOnce({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 })
      .mockResolvedValue({ status: "settled", seat: 1, deadline: Date.now() / 1000 + 600 });
    const hook = useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    await hook.tick(); // the closed street is on screen
    await hook.tick(); // the next street is read and waits for the 600 ms pause
    expect(tablesShown()).toEqual([table]);
    await hook.tick(); // settled: the final board
    expect(tablesShown().at(-1)).toBe(finalBoard);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tablesShown().at(-1)).toBe(finalBoard);
  });

  it("a check that closes a street changes what the page shows though no chip, turn or deadline moved", () => {
    const { table } = closedTable();
    const before = { ...table, revealOwed: false, closedSlot: 0 };
    expect({ ...before, revealOwed: true, closedSlot: 500 }).toMatchObject({ toAct: before.toAct, deadline: before.deadline, bets: before.bets, stacks: before.stacks, phase: before.phase });
    expect(tableKey(table as never)).not.toBe(tableKey(before as never));
    // and a second street closed by a check in the same hand differs from the first
    expect(tableKey({ ...table, closedSlot: 501 } as never)).not.toBe(tableKey(table as never));
  });
});

describe("Hold'em, the settled page after finalize closed the Assignment (ticket 11)", () => {
  it("reads the final table through the Assignment it saw while the Match ran", async () => {
    vi.useFakeTimers();
    const idle = decodeTable(key, coder.decode("table", Buffer.from(fixture.idle_table, "hex")));
    const table = { ...idle, status: 1, tablePhase: 2, phase: 2, toAct: 1, deadline: Date.now() / 1000 + 600 };
    const assignment = { ...decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex"))), generation: table.generation, index: table.index, epoch: table.epoch, tesoroMatch: table.tesoroMatch };
    // Finalize closed the Assignment: it reads as missing from the moment the Match is settled.
    const readAssignment = vi.fn().mockResolvedValueOnce(assignment).mockResolvedValue(null);
    const readTableOnBase = vi.fn().mockResolvedValue(table);
    mocks.getHoldem.mockReturnValue({ readAssignment, readTable: vi.fn().mockResolvedValue(table), readTableOnBase });
    mocks.fetchMatch
      .mockResolvedValueOnce({ status: "active", seat: 1, deadline: Date.now() / 1000 + 600 })
      .mockResolvedValue({ status: "settled", seat: 1, deadline: Date.now() / 1000 + 600, winner: "joiner" });
    useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    await vi.advanceTimersByTimeAsync(4_000);
    expect(readTableOnBase).toHaveBeenCalledWith(assignment);
  });
});

describe("Hold'em, a settled Match left open (runtime-perf 05)", () => {
  function useSettledMatch() {
    vi.useFakeTimers();
    const idle = decodeTable(key, coder.decode("table", Buffer.from(fixture.idle_table, "hex")));
    const table = { ...idle, status: 1, tablePhase: 2, phase: 2, toAct: 1, deadline: Date.now() / 1000 + 600 };
    const assignment = { ...decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex"))), generation: table.generation, index: table.index, epoch: table.epoch, tesoroMatch: table.tesoroMatch };
    const readTableOnBase = vi.fn().mockResolvedValue(table);
    mocks.getHoldem.mockReturnValue({ readAssignment: vi.fn().mockResolvedValue(assignment), readTable: vi.fn().mockResolvedValue(table), readTableOnBase });
    mocks.fetchMatch.mockResolvedValue({ status: "settled", seat: 1, deadline: Date.now() / 1000 + 600, winner: "joiner" });
    const onSettled = vi.fn();
    useHoldemMatch(`${key.toBase58()}-0`, { publicKey: key } as never, onSettled);
    for (const effect of mocks.effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    return { readTableOnBase, onSettled };
  }

  it("shows the result once, then reads nothing more once the Match is finished", async () => {
    mocks.finishMatchFree.mockResolvedValue({ done: true, signatures: [] });
    const { readTableOnBase, onSettled } = useSettledMatch();
    await vi.advanceTimersByTimeAsync(3_000);
    const reads = mocks.fetchMatch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.fetchMatch).toHaveBeenCalledTimes(reads);
    expect(readTableOnBase).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(mocks.finishMatchFree).toHaveBeenCalledTimes(1);
  });

  it("keeps driving while the Match still has to be closed, so the finisher is retried", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.finishMatchFree.mockResolvedValue({ done: false, stalled: "step-limit", signatures: [] });
    useSettledMatch();
    await vi.advanceTimersByTimeAsync(3_000);
    const reads = mocks.fetchMatch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.fetchMatch.mock.calls.length).toBeGreaterThan(reads + 5);
    expect(mocks.finishMatchFree.mock.calls.length).toBeGreaterThan(5);
  });
});
