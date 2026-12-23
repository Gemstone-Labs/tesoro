import { afterEach, describe, expect, it, vi } from "vitest";
import { STATUS, type Table } from "./chain";
import { REVEAL_PAUSE_MS, REVEAL_RETRY_MS, REVEAL_TRIES, closedStreetId, owesReveal, readOrder, revealHoldMs, revealPacer, sendReveal, sharedReveal } from "./reveal";

const table = (over: Partial<Table> = {}) => ({ status: STATUS.live, revealOwed: true, ...over }) as Table;
/** What the rollup sender throws: the step, the error as JSON and the program's log lines. */
const refused = (name: string, code: number) => new Error(`reveal failed 5sig: {"InstructionError":[1,{"Custom":${code}}]}\nProgram log: AnchorError thrown in programs/holdem/src/engine.rs:146. Error Code: ${name}. Error Number: ${code}.`);
const io = (reveal: () => Promise<unknown>, reads: (Table | null)[]) => {
  const read = vi.fn(async () => (reads.length > 1 ? reads.shift()! : reads[0]));
  const sleep = vi.fn(async () => {});
  return { reveal: vi.fn(reveal), read, sleep };
};

describe("the pause before the cards turn", () => {
  it("is 600 ms", () => {
    expect(REVEAL_PAUSE_MS).toBe(600);
  });

  it("holds what the reveal brought until 600 ms after the closed street was shown, and nothing else", () => {
    const closed = table();
    expect(revealHoldMs(closed, 10_000, 10_000)).toBe(600);
    expect(revealHoldMs(closed, 10_000, 10_450)).toBe(150);
    expect(revealHoldMs(closed, 10_000, 10_600)).toBe(0);
    expect(revealHoldMs(closed, 10_000, 99_000)).toBe(0);
    // a read after an open street, a first read, a finished Match: shown at once
    expect(revealHoldMs(table({ revealOwed: false }), 10_000, 10_000)).toBe(0);
    expect(revealHoldMs(null, 0, 10_000)).toBe(0);
    expect(revealHoldMs(table({ status: STATUS.over }), 10_000, 10_000)).toBe(0);
  });
});

describe("sendReveal", () => {
  it("sends once and returns the table after it", async () => {
    const after = table({ revealOwed: false });
    const x = io(async () => "sig", [after]);
    expect(await sendReveal(x)).toBe(after);
    expect(x.reveal).toHaveBeenCalledTimes(1);
    expect(x.sleep).not.toHaveBeenCalled();
  });

  it("sends again after RevealTooSoon, with a short wait, until it lands", async () => {
    const after = table({ revealOwed: false });
    let n = 0;
    const x = io(async () => {
      if (n++ < 2) throw refused("RevealTooSoon", 6048);
      return "sig";
    }, [after]);
    expect(await sendReveal(x)).toBe(after);
    expect(x.reveal).toHaveBeenCalledTimes(3);
    expect(x.sleep.mock.calls).toEqual([[REVEAL_RETRY_MS], [REVEAL_RETRY_MS]]);
  });

  it("knows RevealTooSoon by its number when the rollup returned no log", async () => {
    let n = 0;
    const x = io(async () => {
      if (n++ < 1) throw new Error('reveal failed 5sig: {"InstructionError":[1,{"Custom":6048}]}\n');
      return "sig";
    }, [table({ revealOwed: false })]);
    await sendReveal(x);
    expect(x.reveal).toHaveBeenCalledTimes(2);
  });

  it("stops after a few tries and leaves the rest to the next read", async () => {
    const still = table();
    const x = io(async () => {
      throw refused("RevealTooSoon", 6048);
    }, [still]);
    expect(await sendReveal(x)).toBe(still);
    expect(x.reveal).toHaveBeenCalledTimes(REVEAL_TRIES);
  });

  it("reads the table again when another sender's reveal landed first: the next street", async () => {
    const after = table({ revealOwed: false });
    const x = io(async () => {
      throw refused("NothingToReveal", 6047);
    }, [after]);
    expect(await sendReveal(x)).toBe(after);
    expect(x.reveal).toHaveBeenCalledTimes(1);
  });

  it("reads the table again when the other sender's reveal ended the Match", async () => {
    const over = table({ status: STATUS.over, revealOwed: false });
    const x = io(async () => {
      throw refused("NotLive", 6007);
    }, [over]);
    expect(await sendReveal(x)).toBe(over);
  });

  it("throws a failure that leaves the reveal owed", async () => {
    const x = io(async () => {
      throw new Error("reveal not confirmed 5sig");
    }, [table()]);
    await expect(sendReveal(x)).rejects.toThrow("not confirmed");
  });

  it("owesReveal is a live table with the flag", () => {
    expect(owesReveal(table())).toBe(true);
    expect(owesReveal(table({ revealOwed: false }))).toBe(false);
    // a Match voided while a reveal was owed keeps the flag and shows no card
    expect(owesReveal(table({ status: STATUS.cancelled }))).toBe(false);
  });
});

describe("revealPacer", () => {
  afterEach(() => vi.useRealTimers());
  type Read = { status: number; revealOwed: boolean; n: string };
  const open = (n: string): Read => ({ status: STATUS.live, revealOwed: false, n });
  const closed = (n: string): Read => ({ status: STATUS.live, revealOwed: true, n });
  const pacer = () => {
    vi.useFakeTimers({ now: 50_000 });
    const seen: string[] = [];
    return { seen, p: revealPacer<Read>((t) => seen.push(t.n), (t) => t.n) };
  };

  it("shows ordinary reads at once and each only once", () => {
    const { seen, p } = pacer();
    p.apply(open("a"));
    p.apply(open("a"));
    p.apply(open("b"));
    expect(seen).toEqual(["a", "b"]);
  });

  it("shows the closed street at once and what the reveal brought 600 ms after it, however fast the reveal was", async () => {
    const { seen, p } = pacer();
    p.apply(open("bet"));
    p.apply(closed("called"));
    expect(seen).toEqual(["bet", "called"]);
    await vi.advanceTimersByTimeAsync(80);
    p.apply(open("flop"));
    await vi.advanceTimersByTimeAsync(REVEAL_PAUSE_MS - 80 - 1);
    expect(seen).toEqual(["bet", "called"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual(["bet", "called", "flop"]);
  });

  it("does not add to a reveal that took longer than the pause", async () => {
    const { seen, p } = pacer();
    p.apply(closed("called"));
    await vi.advanceTimersByTimeAsync(REVEAL_PAUSE_MS + 400);
    p.apply(open("flop"));
    expect(seen).toEqual(["called", "flop"]);
  });

  it("ends the pause with the newest read, and ignores the closed read seen again meanwhile", async () => {
    const { seen, p } = pacer();
    p.apply(closed("called"));
    await vi.advanceTimersByTimeAsync(100);
    p.apply(open("flop"));
    await vi.advanceTimersByTimeAsync(100);
    p.apply(open("flop, a bet"));
    await vi.advanceTimersByTimeAsync(REVEAL_PAUSE_MS);
    expect(seen).toEqual(["called", "flop, a bet"]);
    p.apply(open("flop, a bet"));
    expect(seen).toHaveLength(2);
  });

  it("shows nothing after stop", async () => {
    const { seen, p } = pacer();
    p.apply(closed("called"));
    p.apply(open("flop"));
    p.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seen).toEqual(["called"]);
  });
});

describe("readOrder: an older read never replaces a newer one", () => {
  it("drops a read taken at an earlier slot, however late it arrives", () => {
    const order = readOrder();
    const [a, b] = [order.begin(), order.begin()];
    expect(order.accept({ readSlot: 11 }, b)).toBe(true);
    expect(order.accept({ readSlot: 10 }, a)).toBe(false);
    // and a request that began later but was answered from an earlier slot
    expect(order.accept({ readSlot: 10 }, order.begin())).toBe(false);
    expect(order.accept({ readSlot: 12 }, order.begin())).toBe(true);
  });

  it("at the same slot, the request that began later wins and the earlier one is dropped", () => {
    const order = readOrder();
    const [a, b] = [order.begin(), order.begin()];
    expect(order.accept({ readSlot: 10 }, b)).toBe(true);
    expect(order.accept({ readSlot: 10 }, a)).toBe(false);
    expect(order.accept({ readSlot: 10 }, b)).toBe(false);
  });

  it("without a slot it goes by the order the requests began", () => {
    const order = readOrder();
    const [a, b] = [order.begin(), order.begin()];
    expect(order.accept({}, b)).toBe(true);
    expect(order.accept({}, a)).toBe(false);
  });

  describe("with the pacer", () => {
    afterEach(() => vi.useRealTimers());
    const key = (t: Table) => `${t.phase}:${t.revealOwed}`;
    function screen() {
      vi.useFakeTimers();
      const shown: string[] = [];
      const pacer = revealPacer<Table>((t) => shown.push(key(t)), key);
      const order = readOrder();
      const arrive = (t: Table, seq: number) => order.accept(t, seq) && pacer.apply(t);
      return { shown, order, arrive };
    }
    const closed = table({ phase: 1, readSlot: 10 });
    const flop = table({ phase: 2, revealOwed: false, readSlot: 11 });

    it("an older closed-street answer that arrives during the pause does not replace the flop that waits", async () => {
      const { shown, order, arrive } = screen();
      arrive(closed, order.begin());
      const [slow, fast] = [order.begin(), order.begin()];
      arrive(flop, fast);
      await vi.advanceTimersByTimeAsync(100);
      arrive(closed, slow);
      await vi.advanceTimersByTimeAsync(REVEAL_PAUSE_MS);
      expect(shown).toEqual(["1:true", "2:false"]);
    });

    it("nor one that arrives after the pause: the flop stays on screen", async () => {
      const { shown, order, arrive } = screen();
      arrive(closed, order.begin());
      const [slow, fast] = [order.begin(), order.begin()];
      arrive(flop, fast);
      await vi.advanceTimersByTimeAsync(REVEAL_PAUSE_MS);
      arrive(closed, slow);
      await vi.advanceTimersByTimeAsync(REVEAL_PAUSE_MS);
      expect(shown).toEqual(["1:true", "2:false"]);
    });
  });
});

describe("sharedReveal: one reveal in flight per closed street", () => {
  it("starts once however many readers ask, and never makes them wait", async () => {
    let land!: () => void;
    const send = vi.fn(() => new Promise<void>((r) => (land = r)));
    const reveals = sharedReveal<string>(send);
    reveals.kick("street-1", "a");
    reveals.kick("street-1", "a");
    reveals.kick("street-1", "a");
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
    expect(reveals.busy("street-1")).toBe(true);
    // another street is its own reveal
    reveals.kick("street-2", "a");
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(2);
    land();
    await vi.waitFor(() => expect(reveals.busy("street-2")).toBe(false));
  });

  it("forgets a reveal that failed, so the next read that still shows the street closed sends it again", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("rollup down")).mockResolvedValue(undefined);
    const reveals = sharedReveal<string>(send);
    reveals.kick("s", "a");
    await vi.waitFor(() => expect(reveals.busy("s")).toBe(false));
    reveals.kick("s", "a");
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  });

  it("names a closed street by table, Match, hand, street and the slot it closed in", () => {
    const t = { generation: 2, index: 3, epoch: 7, handNo: 4, phase: 2, closedSlot: 500 };
    expect(closedStreetId(t)).toBe("2:3:7:4:2:500");
    expect(closedStreetId({ ...t, closedSlot: 501 })).not.toBe(closedStreetId(t));
  });
});

describe("readOrder: closed at settlement", () => {
  it("accepts nothing after close, not even a read from a later slot", () => {
    const order = readOrder();
    expect(order.accept({ readSlot: 10 }, order.begin())).toBe(true);
    order.close();
    expect(order.accept({ readSlot: 99 }, order.begin())).toBe(false);
  });
});
