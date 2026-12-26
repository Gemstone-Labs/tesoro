import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { onFakeTime } from "./fake-time.ts";
import { BPF_LOADER_UPGRADEABLE, programDataOf } from "./kit.ts";
import { LOADER_V4, readUntil, servedElf, within } from "./served-wait.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const never = <T>() => new Promise<T>(() => undefined);
const match = (v: string) => v === "fresh";

describe("readUntil: a HARD deadline", () => {
  it("abandons a stalled read at the deadline", async () => {
    const { value: r, took } = await onFakeTime(() => readUntil<string>({ read: () => never(), matches: match, deadline: Date.now() + 120, pollMs: 10 }));
    assert.equal(r.ok, false);
    assert.equal(took, 120);
    assert.match(r.error, /abandoned|deadline/);
  });

  it("discards a match that completes after the deadline (the read blocks past it, then resolves at once)", async () => {
    const deadline = Date.now() + 60;
    const r = await readUntil<string>({
      read: async () => {
        await Promise.resolve(); // the deadline timer is armed; the overrun below happens inside the read
        while (Date.now() <= deadline + 20) {
          /* a synchronous decode that overruns the deadline */
        }
        return "fresh";
      },
      matches: match,
      deadline,
      pollMs: 10,
    });
    assert.equal(r.ok, false);
    assert.equal(r.value, null);
    assert.match(r.error, /after the deadline/);
  });

  it("accepts a stale read followed by a fresh one inside the deadline", async () => {
    const seq = ["stale", "stale", "fresh"];
    let i = 0;
    const r = await readUntil<string>({ read: async () => seq[i++] ?? "fresh", matches: match, deadline: Date.now() + 500, pollMs: 10 });
    assert.equal(r.ok, true);
    assert.equal(r.reads, 3);
  });

  it("retries a transport error inside the deadline", async () => {
    let i = 0;
    const r = await readUntil<string>({
      read: async () => {
        if (i++ < 2) throw new Error("fetch failed");
        return "fresh";
      },
      matches: match,
      deadline: Date.now() + 500,
      pollMs: 10,
    });
    assert.equal(r.ok, true);
  });

  for (const { pollMs, starts } of [
    { pollMs: 300, starts: [0] }, // the first sleep is already longer than the time left
    { pollMs: 60, starts: [0, 60] }, // the second one is
  ]) {
    it(`never starts a read after the deadline and cuts the last sleep to it (a read every ${pollMs} ms)`, async () => {
      const read: number[] = [];
      const { value: r, took } = await onFakeTime(() => {
        const began = Date.now();
        return readUntil<string>({ read: async () => (read.push(Date.now() - began), "stale"), matches: match, deadline: began + 100, pollMs });
      });
      assert.equal(r.ok, false);
      assert.deepEqual(read, starts, "a read started at or after the deadline");
      assert.equal(took, 100, "the last sleep was not cut to the deadline");
    });
  }

  it("makes no read at all when the deadline has already passed", async () => {
    let calls = 0;
    const r = await readUntil<string>({ read: async () => (calls++, "fresh"), matches: match, deadline: Date.now() - 1 });
    assert.equal(r.ok, false);
    assert.equal(calls, 0);
  });
});

describe("servedElf: both account reads share one deadline", () => {
  const program = new PublicKey("11111111111111111111111111111112");
  const elf = Buffer.alloc(0x80);
  elf.set([0x7f, 0x45, 0x4c, 0x46]);
  elf.writeUInt32LE(3, 0x30);

  it("reads a LoaderV4 account from byte 0", async () => {
    const conn = { getAccountInfo: async () => ({ owner: new PublicKey(LOADER_V4), data: elf }) };
    const s = await servedElf(conn, program, 0x80, Date.now() + 1000);
    assert.equal(s?.sbpf, 3);
  });

  it("abandons the SECOND (ProgramData) read when it stalls past the deadline", async () => {
    const pointer = Buffer.alloc(36);
    programDataOf(program).toBuffer().copy(pointer, 4);
    let calls = 0;
    const conn = {
      getAccountInfo: async () => (++calls === 1 ? { owner: BPF_LOADER_UPGRADEABLE, data: pointer } : never<never>()),
    };
    const { took } = await onFakeTime(() => assert.rejects(servedElf(conn, program, 0x80, Date.now() + 100), /abandoned|deadline/));
    assert.equal(took, 100);
    assert.equal(calls, 2);
  });

  it("does not start the second read when the first completed after the deadline", async () => {
    const pointer = Buffer.alloc(36);
    programDataOf(program).toBuffer().copy(pointer, 4);
    let calls = 0;
    const deadline = Date.now() + 40;
    const conn = {
      getAccountInfo: async () => {
        calls++;
        while (Date.now() <= deadline + 10) {
          /* the first response arrives late */
        }
        return { owner: BPF_LOADER_UPGRADEABLE, data: pointer };
      },
    };
    await assert.rejects(servedElf(conn, program, 0x80, deadline), /deadline/);
    assert.equal(calls, 1);
  });
});

describe("within", () => {
  it("passes a value that arrives in time", async () => {
    assert.equal(await within(sleep(5).then(() => 7), Date.now() + 500), 7);
  });
});
