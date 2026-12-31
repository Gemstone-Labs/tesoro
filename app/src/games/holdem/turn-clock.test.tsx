// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AnchorProvider, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import { Profiler, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import idl from "@/lib/chain/idl/holdem.json";
import { PHASE, STATUS, decodeTable, type Table } from "./chain";
import { HoldemTable } from "./HoldemTable";

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "../keeper/fixtures/holdem-layouts.json"), "utf8"));
const coder = new Program(idl as unknown as Idl, new AnchorProvider(new Connection("http://127.0.0.1:1"), {} as never, {})).coder.accounts;
const idle = decodeTable(new PublicKey(new Uint8Array(32).fill(1)), coder.decode("table", Buffer.from(fixture.idle_table, "hex")));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Half a second past a whole second, so the countdown's steps fall between the test's own 250 ms steps.
const START_MS = 1_900_000_000_500;
const DEADLINE = 1_900_000_030; // 29.5 s after START_MS: the clock shows 30
let root: Root;
let host: HTMLElement;
let commits = 0;

const table = (over: Partial<Table> = {}): Table => ({ ...idle, status: STATUS.live, phase: PHASE.preflop, toAct: 0, deadline: DEADLINE, ...over });
const mount = (t: Table, clockOffsetMs?: number) =>
  act(() =>
    root.render(
      <Profiler id="table" onRender={() => void commits++}>
        <HoldemTable table={t} seat={0} hole={null} busy={null} ended={false} onAct={() => {}} onClaim={() => {}} clockOffsetMs={clockOffsetMs} />
      </Profiler>,
    ),
  );
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** Advances in 250 ms steps, each its own act, so every timer-driven update gets its own commit (one act batches them). */
const step = async (ms: number) => {
  for (let t = 0; t < ms; t += 250) await advance(250);
};
/** How much of the turn ring is still lit, as the active seat draws it (1 - strokeDashoffset). */
const ring = () => {
  const arcs = [...host.querySelectorAll(".hd-ring-arc")].map((a) => 1 - Number(a.getAttribute("stroke-dashoffset")));
  return Math.max(...arcs);
};

beforeEach(() => {
  vi.useFakeTimers({ now: START_MS, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  commits = 0;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the Hold'em turn clock", () => {
  it("re-renders the table once per displayed second, not four times a second", async () => {
    await mount(table());
    await step(1000); // let the first frame's effects settle
    const before = commits;
    await step(4000);
    expect(commits - before).toBe(4);
  });

  it("shows the same whole seconds at the same moments: ceil(deadline - now)", async () => {
    await mount(table());
    expect(ring()).toBeCloseTo(30 / 30);
    // 0.25 s before the deadline's 20 s mark the clock still shows 21; at the mark it shows 20
    await advance(DEADLINE * 1000 - 20_000 - START_MS - 250);
    expect(ring()).toBeCloseTo(21 / 30);
    await advance(250);
    expect(ring()).toBeCloseTo(20 / 30);
  });

  it("counts on the rollup's clock when the device's is a minute off (ticket 64)", async () => {
    vi.setSystemTime(START_MS - 60_000); // the device is 60 s slow: on its own clock the turn has 90 s left
    await mount(table(), 60_000);
    expect(ring()).toBeCloseTo(30 / 30);
    await advance(DEADLINE * 1000 - 20_000 - START_MS);
    expect(ring()).toBeCloseTo(20 / 30);
    await mount(table(), 50_000); // the rollup's clock was read again
    expect(ring()).toBeCloseTo(30 / 30);
  });

  it("follows a new deadline as soon as the table moves to the next turn", async () => {
    await mount(table());
    await advance(5000);
    expect(ring()).toBeCloseTo(25 / 30);
    await mount(table({ deadline: DEADLINE + 5 }));
    expect(ring()).toBeCloseTo(30 / 30);
  });

  it("offers the timeout claim once the opponent's turn is more than a second over", async () => {
    await mount(table({ toAct: 1 }));
    await advance(DEADLINE * 1000 - START_MS + 1000);
    expect(host.querySelector(".hdx-claim")).toBeNull();
    await advance(1000);
    expect(host.querySelector(".hdx-claim")).not.toBeNull();
  });
});

describe("the Hold'em table while a street waits for its reveal", () => {
  // The opponent's call closed the street: `toAct` still names them and `deadline` is the one their call beat.
  const closed = (over: Partial<Table> = {}) => table({ toAct: 1, revealOwed: true, closedSlot: 500, ...over });
  const says = () => host.querySelector("[role=status]")?.textContent ?? "";

  it("shows nobody's turn and no clock on either seat", async () => {
    await mount(table({ toAct: 1 }));
    expect(host.querySelectorAll(".hdx-seat.active")).toHaveLength(1);
    await mount(closed());
    expect(says()).toContain("Showing the cards");
    expect(says()).not.toContain("turn");
    expect(host.querySelectorAll(".hdx-seat.active, .hd-ava.active, .hd-ava.low")).toHaveLength(0);
    expect(ring()).toBe(0);
    await advance(25_000);
    expect(host.querySelectorAll(".hdx-seat.active, .hd-ava.active, .hd-ava.low")).toHaveLength(0);
    expect(ring()).toBe(0);
  });

  it("offers no timeout claim, however long the reveal takes", async () => {
    await mount(closed());
    await advance(DEADLINE * 1000 - START_MS + 3_600_000);
    expect(host.querySelector(".hdx-claim")).toBeNull();
  });

  it("keeps the action buttons off for the seat whose check closed the street", async () => {
    await mount(table({ toAct: 0 }));
    const off = () => [...host.querySelectorAll<HTMLButtonElement>(".hdx-btn")].every((b) => b.disabled);
    expect(off()).toBe(false);
    await mount(closed({ toAct: 0 }));
    expect(off()).toBe(true);
  });

  it("gives the turn and the clock back when the reveal lands", async () => {
    await mount(closed());
    await mount(table({ toAct: 0, phase: PHASE.flop, deadline: DEADLINE + 40 }));
    expect(says()).toContain("Your turn");
    await advance(DEADLINE * 1000 - START_MS + 30_000);
    expect(ring()).toBeCloseTo(10 / 30);
  });
});
