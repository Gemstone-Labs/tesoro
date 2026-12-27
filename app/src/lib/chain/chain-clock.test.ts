import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import holdemIdl from "./idl/holdem.json";
import { CLOCK_READ_MS, ChainClock, readClockAccount, wakeOnReturn } from "./chain-clock";

const NOW = 1_900_000_000_000;
const S = NOW / 1000;
const settle = () => vi.advanceTimersByTimeAsync(0);
const refusal = (name: string) => new Error(`check_in failed\nProgram ${holdemIdl.address} failed: custom program error: ${holdemIdl.errors.find((e) => e.name === name)!.code}`);

beforeEach(() => void vi.useFakeTimers({ now: NOW }));
afterEach(() => void vi.useRealTimers());

describe("ChainClock", () => {
  it.each([60, -60])("runs on the chain's time when the device is %i s ahead", async (ahead) => {
    const clock = new ChainClock(async () => S - ahead, holdemIdl.address);
    clock.sync();
    await settle();
    expect(clock.aheadMs()).toBe(-ahead * 1000 + 500);
    // The deadline's own second still counts, as in the programs.
    expect(clock.passed(S - ahead)).toBe(false);
    expect(clock.passed(S - ahead - 1)).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clock.passed(S - ahead)).toBe(true);
  });

  it("does not move when the device's clock is set", async () => {
    const clock = new ChainClock(async () => S, holdemIdl.address);
    clock.sync();
    await settle();
    vi.setSystemTime(NOW + 60_000);
    expect(clock.now()).toBe(NOW + 500);
    expect(clock.passed(S + 30)).toBe(false);
  });

  it("counts the trip: never sure too early, and the likeliest time in the middle", async () => {
    const clock = new ChainClock(() => new Promise((r) => setTimeout(() => r(S), 1_000)), holdemIdl.address);
    clock.sync();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clock.now()).toBe(NOW + 1_000);
    expect(clock.passed(S)).toBe(false);
  });

  it("knows nothing before a read: no deadline has passed, and a claim waits for the answer", async () => {
    const clock = new ChainClock(() => new Promise(() => undefined), holdemIdl.address);
    clock.sync();
    expect(clock.known).toBe(false);
    expect(clock.now()).toBe(Date.now());
    expect(clock.aheadMs()).toBe(0);
    expect(clock.passed(S - 100)).toBe(false);
    expect(clock.claimable(S - 100)).toBe(false);
    // No answer is a failed read: a claim then goes on the device's word, a check-in is still never held back.
    await vi.advanceTimersByTimeAsync(CLOCK_READ_MS);
    expect(clock.claimable(S - 100)).toBe(true);
    expect(clock.claimable(S + 100)).toBe(false);
    expect(clock.passed(S - 100)).toBe(false);
  });

  it("reads once, again after a failure, and again after the page returns", async () => {
    const read = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error("503")).mockResolvedValueOnce(0).mockResolvedValue(S);
    const clock = new ChainClock(read, holdemIdl.address);
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const stop = wakeOnReturn(clock, page as unknown as Document);
    for (const [wait, known] of [[0, false], [1_000, false], [2_000, true], [60_000, true]] as const) {
      await vi.advanceTimersByTimeAsync(wait);
      clock.sync();
      clock.sync();
      await settle();
      expect(clock.known).toBe(known);
    }
    expect(read).toHaveBeenCalledTimes(3);
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    clock.sync();
    expect(read).toHaveBeenCalledTimes(3);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    clock.sync();
    await settle();
    expect(read).toHaveBeenCalledTimes(4);
    stop();
    page.dispatchEvent(new Event("visibilitychange"));
    clock.sync();
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("reads again after a return that came while a read was out", async () => {
    const read = vi.fn(async () => S);
    const clock = new ChainClock(read, holdemIdl.address);
    clock.sync();
    clock.wake();
    await settle();
    clock.sync();
    expect(read).toHaveBeenCalledTimes(2);
  });

  // The answer was made as the page fell asleep and is read 90 s later. On a phone the monotonic clock stood still; elsewhere it ran on.
  it.each(["stood still", "ran on"])("throws away an answer read after the page slept, and asks again (its clock %s)", async (monotonic) => {
    let answer: (secs: number) => void = () => {};
    const read = vi.fn<() => Promise<number>>().mockImplementationOnce(() => new Promise((r) => (answer = r))).mockResolvedValue(S + 90);
    const clock = new ChainClock(read, holdemIdl.address);
    clock.sync();
    vi.setSystemTime(NOW + 90_000);
    const slept = monotonic === "ran on" ? vi.spyOn(performance, "now").mockReturnValue(performance.now() + 90_000) : null;
    answer(S);
    await settle();
    // S as of now would be 90 s behind.
    expect(clock.known).toBe(false);
    clock.sync();
    await settle();
    slept?.mockRestore();
    expect(read).toHaveBeenCalledTimes(2);
    if (!slept) expect(clock.now()).toBe(NOW + 90_500);
    else expect(clock.known).toBe(true);
  });

  it("waits longer after each failed read, up to half a minute, and not at all after a return", async () => {
    const chance = vi.spyOn(Math, "random").mockReturnValue(1);
    const read = vi.fn(async () => Promise.reject(new Error("503")));
    const clock = new ChainClock(read, holdemIdl.address);
    const at: number[] = [];
    for (let s = 0; s <= 100; s++) {
      const before = read.mock.calls.length;
      clock.sync();
      if (read.mock.calls.length > before) at.push(s);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(at).toEqual([0, 1, 3, 7, 15, 31, 61, 91]);
    clock.wake();
    clock.sync();
    expect(read).toHaveBeenCalledTimes(9);
    await settle();
    // Not every page waits as long: the shortest first pause is three quarters of a second.
    chance.mockReturnValue(0);
    clock.wake();
    clock.sync();
    await vi.advanceTimersByTimeAsync(740);
    clock.sync();
    expect(read).toHaveBeenCalledTimes(10);
    await vi.advanceTimersByTimeAsync(20);
    clock.sync();
    expect(read).toHaveBeenCalledTimes(11);
    chance.mockRestore();
  });

  it("notices a sleep no event told it of, by the device's two clocks, and asks again once", async () => {
    const read = vi.fn<() => Promise<number>>().mockResolvedValueOnce(S).mockRejectedValue(new Error("503"));
    const clock = new ChainClock(read, holdemIdl.address);
    clock.sync();
    await settle();
    vi.setSystemTime(NOW + 1_500);
    clock.sync();
    expect(read).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + 40_000);
    for (let i = 0; i < 3; i++) {
      clock.sync();
      await settle();
    }
    expect(read).toHaveBeenCalledTimes(2);
    // What it knew before the sleep still bounds the time from below, never from above.
    expect(clock.passed(S)).toBe(false);
    expect(clock.hold(NOW + 40_000)).toBe(NOW + 40_000);
  });

  it("believes a stamp the chain made since over an old answer, asks again, and refuses the same old answer", async () => {
    const read = vi.fn<() => Promise<number>>().mockResolvedValueOnce(S - 40).mockResolvedValueOnce(S - 40).mockResolvedValue(S + 3);
    const clock = new ChainClock(read, holdemIdl.address);
    clock.sync();
    await settle();
    clock.atLeast(S);
    expect(clock.now()).toBe(NOW + 500);
    clock.sync();
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(clock.now()).toBe(NOW + 500);
    await vi.advanceTimersByTimeAsync(3_000);
    clock.sync();
    await settle();
    expect(read).toHaveBeenCalledTimes(3);
    expect(clock.now()).toBe(NOW + 3_500);
    // A stamp the answer allows changes nothing.
    clock.atLeast(S + 3);
    clock.sync();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("refuses an old answer that a stamp seen before it already ruled out", async () => {
    const read = vi.fn<() => Promise<number>>().mockResolvedValueOnce(S - 40).mockResolvedValue(S + 1);
    const clock = new ChainClock(read, holdemIdl.address);
    clock.atLeast(S);
    clock.sync();
    await settle();
    expect(clock.known).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    clock.sync();
    await settle();
    expect(clock.now()).toBe(NOW + 1_500);
  });

  it("after a wake, takes each later stamp for the time while no read works", async () => {
    const read = vi.fn<() => Promise<number>>().mockResolvedValueOnce(S).mockRejectedValue(new Error("503"));
    const clock = new ChainClock(read, holdemIdl.address);
    clock.sync();
    await settle();
    clock.wake();
    clock.atLeast(S + 40);
    expect(clock.now()).toBe(NOW + 40_000);
    clock.atLeast(S + 65);
    expect(clock.now()).toBe(NOW + 65_000);
    clock.atLeast(S + 50);
    expect(clock.now()).toBe(NOW + 65_000);
    expect(clock.passed(S + 64)).toBe(true);
    expect(clock.passed(S + 65)).toBe(false);
  });

  it("holds another estimate to what its read allows, until the page may have slept", async () => {
    const clock = new ChainClock(async () => S, holdemIdl.address);
    expect(clock.hold(NOW - 40_000)).toBe(NOW - 40_000);
    clock.sync();
    await settle();
    expect(clock.hold(NOW - 40_000)).toBe(NOW);
    expect(clock.hold(NOW + 300)).toBe(NOW + 300);
    expect(clock.hold(NOW + 40_000)).toBe(NOW + 1_000);
    clock.wake();
    expect(clock.hold(NOW + 40_000)).toBe(NOW + 40_000);
    expect(clock.hold(NOW - 40_000)).toBe(NOW);
  });

  it("takes the program's refusal for the time, and no other error", async () => {
    const clock = new ChainClock(async () => Promise.reject(new Error("503")), holdemIdl.address);
    expect(clock.refused(new Error("503"), S)).toBe(false);
    expect(clock.refused(refusal("NotTimedOut"), S)).toBe(false);
    expect(clock.passed(S)).toBe(false);
    expect(clock.refused(refusal("StartWindowPassed"), S)).toBe(true);
    expect(clock.passed(S)).toBe(true);
    expect(clock.passed(S + 1)).toBe(false);
  });
});

describe("readClockAccount", () => {
  it("reads unix_timestamp from bytes the devnet rollup served", async () => {
    const data = Buffer.from("A5gHRQAAAAAAAAAAAAAAAIUKAAAAAAAAhgoAAAAAAAAtezBrAAAAAA==", "base64");
    const conn = { getAccountInfo: vi.fn(async () => ({ data })) };
    expect(await readClockAccount(conn as never)).toBe(1_798_339_373);
    expect(conn.getAccountInfo).toHaveBeenCalledWith(SYSVAR_CLOCK_PUBKEY);
    await expect(readClockAccount({ getAccountInfo: async () => null } as never)).rejects.toThrow();
  });
});
