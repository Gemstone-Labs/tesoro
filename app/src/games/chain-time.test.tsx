// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AnchorProvider, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import holdemIdl from "@/lib/chain/idl/holdem.json";
import duelIdl from "@/lib/chain/idl/trading_duel.json";
import vanguardIdl from "@/lib/chain/idl/vanguard.json";
import { matchAddressOf } from "@/lib/chain/match-id";
import * as holdem from "./holdem/chain";
import { useHoldemMatch } from "./holdem/useHoldemMatch";
import * as duel from "./trading-duel/chain";
import { useDuelMatch } from "./trading-duel/useDuelMatch";
import * as vanguard from "./vanguard/chain";
import { useVanguardMatch } from "./vanguard/useVanguardMatch";

const mocks = vi.hoisted(() => ({ fetchMatch: vi.fn(), game: {} as Record<string, unknown> }));
vi.mock("@/lib/auth/context", () => ({ useAuth: () => ({ getAccessToken: async () => null }) }));
vi.mock("@/lib/chain/read", () => ({ fetchMatch: mocks.fetchMatch }));
vi.mock("@/lib/chain/finish-match-client", () => ({ finishMatchFree: vi.fn(), finalizeAndFinishFree: vi.fn() }));
vi.mock("@/lib/chain/client", () => ({ getHoldem: () => mocks.game, getTradingDuel: () => mocks.game, getVanguard: () => mocks.game }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const key = new PublicKey(new Uint8Array(32).fill(1));
const id = `${key.toBase58()}-0`;
const signer = { publicKey: key } as never;
const SEAT = 1;
/** The rollup's time when the page opens, unix ms: a quarter into a second, as any moment is. */
const T0 = 1_900_000_000_250;

const fixtures = (name: string, idl: unknown) => {
  const json = JSON.parse(readFileSync(resolve(process.cwd(), `../keeper/fixtures/${name}-layouts.json`), "utf8"));
  const coder = new Program(idl as Idl, new AnchorProvider(new Connection("http://127.0.0.1:1"), {} as never, {})).coder.accounts;
  return { table: coder.decode("table", Buffer.from(json.idle_table, "hex")), assignment: coder.decode("assignment", Buffer.from(json.assignment, "hex")) };
};

interface GameUnderTest {
  name: string;
  useMatch: (id: string, signer: never) => unknown;
  idl: { address: string; errors: { code: number; name: string }[] };
  table: object;
  assignment: object;
}
const h = fixtures("holdem", holdemIdl);
const d = fixtures("trading-duel", duelIdl);
const v = fixtures("vanguard", vanguardIdl);
const GAMES: GameUnderTest[] = [
  { name: "Hold'em", useMatch: useHoldemMatch, idl: holdemIdl, table: { ...holdem.decodeTable(key, h.table), tablePhase: 1 }, assignment: holdem.decodeAssignment(key, h.assignment) },
  { name: "Vanguard", useMatch: useVanguardMatch, idl: vanguardIdl, table: { ...vanguard.decodeTable(key, v.table), phase: 1 }, assignment: vanguard.decodeAssignment(key, v.assignment) },
  { name: "Trading Duel", useMatch: useDuelMatch, idl: duelIdl, table: { ...duel.decodeTable(key, d.table), phase: 1 }, assignment: duel.decodeAssignment(key, d.assignment) },
];

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

/**
 * A page on a device whose clock is `deviceAheadMs` off, and a rollup with its own clock that decides as the programs do: a
 * check-in lands up to and including the deadline's second, the claim for a missing Player only after it.
 */
async function openPage(g: GameUnderTest, o: { deviceAheadMs: number; leftS: number; checkedIn?: boolean; clockRead?: "ok" | "fails" | "hangs"; /** How old the Clock account is that the rollup serves. */ clockAgeS?: number; /** What the table says beyond the start window (and the Duel or the Battle with it), by the rollup's time. */ live?: (rollupS: number) => object }) {
  vi.useFakeTimers({ now: T0 + o.deviceAheadMs });
  const opened = performance.now();
  let slept = 0;
  let clockRead = o.clockRead ?? "ok";
  let clockAgeS = o.clockAgeS ?? 0;
  const rollupMs = () => T0 + (performance.now() - opened) + slept;
  const rollupS = () => Math.floor(rollupMs() / 1000);
  const deadline = Math.floor(T0 / 1000) + o.leftS;
  const inTime = () => rollupS() <= deadline;
  const refusal = (step: string, name: string) => {
    const code = g.idl.errors.find((e) => e.name === name)!.code;
    return new Error(`${step} failed 5ig: {"InstructionError":[0,{"Custom":${code}}]}\nProgram ${g.idl.address} failed: custom program error: 0x${code.toString(16)}`);
  };
  const sent = { checkIn: 0, claimsTaken: 0, claimsRefused: 0, clockReads: 0, ends: 0 };
  const checkedIn: [boolean, boolean] = [false, o.checkedIn ?? false];
  const assignment = { ...g.assignment, tesoroMatch: matchAddressOf(id), startDeadline: deadline } as unknown as { epoch: number; generation: number; index: number };
  const table = () => ({ ...g.table, epoch: assignment.epoch, generation: assignment.generation, index: assignment.index, tesoroMatch: matchAddressOf(id), startDeadline: deadline, seatsOpen: true, checkedIn: [...checkedIn], ...o.live?.(rollupS()) });
  const checkIn = async () => {
    if (!inTime()) throw refusal("check_in", "StartWindowPassed");
    sent.checkIn++;
    checkedIn[SEAT] = true;
    return "sig";
  };
  const claim = async () => {
    if (inTime()) {
      sent.claimsRefused++;
      throw refusal("claim", "NotTimedOut");
    }
    sent.claimsTaken++;
    return "sig";
  };
  mocks.game = {
    readAssignment: async () => assignment,
    readTable: async () => table(),
    readTableOnBase: async () => null,
    readBattle: async () => ({ tesoroMatch: matchAddressOf(id), status: 0, winner: 255, startDeadline: deadline, entropyDeadline: 0, sq: [], shown: [], ...o.live?.(rollupS()) }),
    watchBattle: async () => () => undefined,
    readDuel: async () => (o.live ? duel.decodeDuel(assignment as never, table() as never) : null),
    tick: async () => "sig",
    end: async () => void sent.ends++,
    readOwnBook: async () => null,
    checkIn,
    expireStart: claim,
    claimTimeout: claim,
    teeConnection: async () => ({
      getAccountInfo: async (address: PublicKey) => {
        expect(address.equals(SYSVAR_CLOCK_PUBKEY)).toBe(true);
        sent.clockReads++;
        if (clockRead === "hangs") return new Promise(() => undefined);
        if (clockRead === "fails") throw new Error("503");
        const data = Buffer.alloc(40);
        data.writeBigInt64LE(BigInt(rollupS() - clockAgeS), 32);
        return { data };
      },
    }),
  };
  mocks.fetchMatch.mockResolvedValue({ status: "active", seat: SEAT, sides: [{}, {}], deadline: deadline + 3_600 });
  let view: { clockOffsetMs?: number; turnSeenAt?: number } = {};
  function Page() {
    view = (g.useMatch(id, signer) as { view: typeof view }).view;
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Page />));
  return {
    sent,
    /** How far the time the screen counts on is ahead of the rollup's, ms. */
    screenError: () => Date.now() + (view.clockOffsetMs ?? 0) - rollupMs(),
    /** How long ago the turn on the screen began, by the screen, ms. */
    turnAge: () => Date.now() - view.turnSeenAt!,
    run: (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms))),
    clock: (state: typeof clockRead) => void (clockRead = state),
    clockAge: (secs: number) => void (clockAgeS = secs),
    /**
     * The page sleeps `ms` of real time: no timer runs and the monotonic clock stands still, as on a phone. The device's clock may be
     * set meanwhile. `silent`: the page was visible all along (a laptop's lid), so no event tells it.
     */
    sleep: async (ms: number, deviceSetByMs = 0, silent = false) => {
      slept += ms;
      vi.setSystemTime(Date.now() + ms + deviceSetByMs);
      if (!silent) await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    },
  };
}

describe.each(GAMES)("$name decides the start window on the rollup's clock (ticket 64)", (g) => {
  it.each([60_000, 20_000, 0, -20_000, -60_000])("checks in with 10 s left on a device %i ms ahead", async (deviceAheadMs) => {
    const page = await openPage(g, { deviceAheadMs, leftS: 10 });
    await page.run(3_000);
    expect(page.sent).toMatchObject({ checkIn: 1, claimsTaken: 0, claimsRefused: 0 });
  });

  it.each([60_000, 20_000, 0, -20_000, -60_000])("claims a missing opponent's Match soon after the window, on a device %i ms ahead", async (deviceAheadMs) => {
    const page = await openPage(g, { deviceAheadMs, leftS: 10, checkedIn: true });
    await page.run(9_000);
    expect(page.sent.claimsTaken).toBe(0);
    await page.run(7_000);
    expect(page.sent.claimsTaken).toBeGreaterThan(0);
  });

  it.each([60_000, -60_000])("reads the clock again when the page wakes and the device's clock moved by %i ms", async (deviceSetByMs) => {
    const page = await openPage(g, { deviceAheadMs: 0, leftS: 40, checkedIn: true });
    await page.run(3_000);
    const before = page.sent.clockReads;
    await page.sleep(20_000, deviceSetByMs);
    await page.run(3_000);
    expect(page.sent.clockReads).toBeGreaterThan(before);
    expect(page.sent).toMatchObject({ claimsTaken: 0, claimsRefused: 0 });
    await page.sleep(15_000);
    await page.run(6_000);
    expect(page.sent.claimsTaken).toBeGreaterThan(0);
  });

  it("asks once while the page stays open", async () => {
    const page = await openPage(g, { deviceAheadMs: 0, leftS: 60, checkedIn: true });
    await page.run(30_000);
    expect(page.sent.clockReads).toBe(1);
  });

  it.each(["fails", "hangs"] as const)("still checks in on a device 60 s ahead when the clock read %s", async (clockRead) => {
    const page = await openPage(g, { deviceAheadMs: 60_000, leftS: 10, clockRead });
    await page.run(6_000);
    expect(page.sent).toMatchObject({ checkIn: 1, claimsTaken: 0 });
  });

  it.each(["fails", "hangs"] as const)("takes the program's refusal as the end of the window when the clock read %s", async (clockRead) => {
    const page = await openPage(g, { deviceAheadMs: -60_000, leftS: -5, clockRead });
    await page.run(10_000);
    expect(page.sent.checkIn).toBe(0);
    expect(page.sent.claimsTaken).toBeGreaterThan(0);
  });

  it("claims after a sleep though the clock can no longer be read", async () => {
    const page = await openPage(g, { deviceAheadMs: 0, leftS: 40, checkedIn: true });
    await page.run(3_000);
    page.clock("fails");
    await page.sleep(50_000);
    await page.run(10_000);
    expect(page.sent.claimsTaken).toBeGreaterThan(0);
  });

  it.each(["fails", "hangs"] as const)("asks less and less often while the clock read %s", async (clockRead) => {
    const page = await openPage(g, { deviceAheadMs: 0, leftS: 200, checkedIn: true, clockRead });
    await page.run(60_000);
    expect(page.sent.clockReads).toBeGreaterThan(2);
    expect(page.sent.clockReads).toBeLessThan(9);
  });

  it("uses the rollup's clock as soon as a later read works", async () => {
    const page = await openPage(g, { deviceAheadMs: -60_000, leftS: 5, checkedIn: true, clockRead: "fails" });
    await page.run(4_000);
    page.clock("ok");
    await page.run(12_000);
    expect(page.sent.claimsTaken).toBeGreaterThan(0);
  });
});

describe("Trading Duel's grid keeps the rollup's time (ticket 64)", () => {
  const g = GAMES[2];
  const startsAt = Math.floor(T0 / 1000) - 60;
  /** A Duel 60 s into its two minutes whose last tick is what `lastTick` says. */
  const live = (lastTick: (rollupS: number) => number) => (rollupS: number) => ({ phase: 2, startsAt, gridAt: startsAt, endsAt: startsAt + 120, lastTick: lastTick(rollupS) });
  const flowing = live((s) => s);
  const stalled = live(() => Math.floor(T0 / 1000) - 40);
  const near = (page: Awaited<ReturnType<typeof openPage>>) => expect(Math.abs(page.screenError())).toBeLessThan(1_500);

  it.each([60_000, 0, -60_000])("with ticks flowing, on a device %i ms ahead, with or without the clock read", async (deviceAheadMs) => {
    for (const clockRead of ["ok", "fails"] as const) {
      const page = await openPage(g, { deviceAheadMs, leftS: -90, checkedIn: true, clockRead, live: flowing });
      await page.run(5_000);
      near(page);
      await act(async () => root?.unmount());
      vi.useRealTimers();
    }
  });

  it.each([60_000, 0, -60_000])("opened while the feed is stalled for 40 s, on a device %i ms ahead", async (deviceAheadMs) => {
    const page = await openPage(g, { deviceAheadMs, leftS: -90, checkedIn: true, live: stalled });
    await page.run(5_000);
    near(page);
    // The grid is not stuck: the Match is ended when its window closes, not 40 s late.
    await page.run(58_000);
    expect(page.sent.ends).toBeGreaterThan(0);
  });

  it("opened while the feed is stalled and the clock cannot be read: the device's clock, not the old stamp", async () => {
    const page = await openPage(g, { deviceAheadMs: 0, leftS: -90, checkedIn: true, clockRead: "fails", live: stalled });
    await page.run(5_000);
    near(page);
  });

  it("after a sleep that no event tells the page of", async () => {
    const page = await openPage(g, { deviceAheadMs: 0, leftS: -90, checkedIn: true, live: flowing });
    await page.run(5_000);
    await page.sleep(30_000, 0, true);
    await page.run(4_000);
    near(page);
  });

  it("when the clock account it read was 40 s old, and stays so", async () => {
    const page = await openPage(g, { deviceAheadMs: 0, leftS: -90, checkedIn: true, clockAgeS: 40, live: flowing });
    await page.run(6_000);
    near(page);
    await page.run(30_000);
    near(page);
    expect(page.sent.clockReads).toBeLessThan(9);
    page.clockAge(0);
    await page.run(20_000);
    near(page);
  });

  it.each(["ok", "fails"] as const)("when the feed stalls mid-Match, and when it comes back (clock read %s)", async (clockRead) => {
    const from = Math.floor(T0 / 1000) + 5;
    const page = await openPage(g, { deviceAheadMs: 60_000, leftS: -90, checkedIn: true, clockRead, live: live((s) => (s > from && s < from + 40 ? from : s)) });
    for (let i = 0; i < 11; i++) {
      await page.run(5_000);
      near(page);
    }
  });
});

describe("the other clocks a Player sees (ticket 64)", () => {
  const T = Math.floor(T0 / 1000);
  /** A hand whose turn goes to the opponent every 20 s, with 30 s on the clock. */
  const hand = (rollupS: number) => ({ tablePhase: 2, status: 1, phase: 2, toAct: 1 - SEAT, deadline: rollupS - ((rollupS - T) % 20) + 30, revealOwed: false, checkedIn: [true, true] });
  const wrongs = {
    "a sleep that no event told of": { sleepMs: 40_000, clockAgeS: 0 },
    "a clock account that was 40 s old": { sleepMs: 0, clockAgeS: 40 },
  };

  it.each(Object.entries(wrongs))("Hold'em's countdown is right after %s", async (_, { sleepMs, clockAgeS }) => {
    const page = await openPage(GAMES[0], { deviceAheadMs: 0, leftS: -90, checkedIn: true, clockAgeS, live: hand });
    await page.run(5_000);
    if (sleepMs) await page.sleep(sleepMs, 0, true);
    else page.clockAge(0);
    await page.run(20_000);
    expect(Math.abs(page.screenError())).toBeLessThan(1_500);
  });

  it.each([true, false])("Hold'em's countdown is right from the next turn on after a sleep, though the clock can no longer be read (sleep untold: %s)", async (silent) => {
    const page = await openPage(GAMES[0], { deviceAheadMs: 0, leftS: -90, checkedIn: true, live: hand });
    await page.run(5_000);
    page.clock("fails");
    await page.sleep(40_000, 0, silent);
    await page.run(22_000);
    for (let i = 0; i < 4; i++) {
      expect(Math.abs(page.screenError())).toBeLessThan(1_500);
      await page.run(10_000);
    }
  });

  it("Vanguard's ring is right after a clock account that was 40 s old", async () => {
    const battle = () => ({ status: 2, phase: 2, turnNo: 3, moves: 4, turn: SEAT, stepsLeft: 0, turnSecs: 10, graceSecs: 1, openingGraceSecs: 10, startedAt: T - 60, deadline: T + 11, checkedIn: [true, true] });
    const page = await openPage(GAMES[1], { deviceAheadMs: 0, leftS: -90, checkedIn: true, clockAgeS: 40, live: battle });
    // React applies the page's updates at the end of each run, and its one-second loop starts with them.
    for (let i = 0; i < 6; i++) await page.run(1_000);
    expect(Math.abs(page.turnAge() - 6_250)).toBeLessThan(1_500);
  });
});
