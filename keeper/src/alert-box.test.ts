import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { endRun, fileAlertBox } from "./alert-box.ts";

const NOW = 1_900_000_000;
const DAY = 86_400;
const file = () => join(mkdtempSync(join(tmpdir(), "alerts-")), "alerts.json");
const alert = (key: string, detail = "d") => ({ key, title: `t ${key}`, detail });

describe("the alert box", () => {
  it("keeps an alert until the app took it, across runs, and then for a day repeats none", async () => {
    const path = file();
    assert.equal(fileAlertBox(path).put(alert("a"), NOW), true);
    assert.equal(await fileAlertBox(path).send(async () => false, NOW), 1);
    assert.equal(await fileAlertBox(path).send(async () => { throw new Error("fetch failed"); }, NOW + 60), 1);
    assert.equal(fileAlertBox(path).put(alert("a", "newer"), NOW + 60), false, "it still waits");
    const posted: string[] = [];
    const take = async (a: { key: string; detail: string }) => (posted.push(`${a.key} ${a.detail}`), true);
    assert.equal(await fileAlertBox(path).send(take, NOW + 120), 0);
    assert.equal(fileAlertBox(path).put(alert("a"), NOW + 120 + DAY - 1), false);
    assert.equal(await fileAlertBox(path).send(take, NOW + 120 + DAY - 1), 0);
    assert.deepEqual(posted, ["a newer"]);
    assert.equal(fileAlertBox(path).put(alert("a"), NOW + 120 + DAY), true);
  });

  it("goes on with the other alerts when the app refuses one", async () => {
    const box = fileAlertBox(file());
    for (const k of ["a", "b", "c"]) box.put(alert(k), NOW);
    assert.equal(await box.send(async (a) => a.key !== "b", NOW), 1);
    assert.deepEqual([box.put(alert("a"), NOW), box.put(alert("b"), NOW), box.put(alert("c"), NOW)], [false, false, false]);
    assert.equal(await box.send(async () => true, NOW), 0);
  });

  for (const [what, bytes] of [["cut short", '{"waiting":[{"key":"a"'], ["of another shape", '{"waiting":{"a":1},"taken":{}}']])
    it(`sets a file ${what} aside, keeps new alerts, and fails the run`, async () => {
      const path = file();
      writeFileSync(path, bytes);
      const box = fileAlertBox(path);
      assert.equal(box.put(alert("b"), NOW), true);
      const posted: string[] = [];
      await assert.rejects(box.send(async (a) => (posted.push(a.key), true), NOW), /set aside/);
      assert.deepEqual(posted, ["b"]);
      const aside = readdirSync(dirname(path)).filter((f) => f.includes("unreadable"));
      assert.deepEqual(aside.map((f) => readFileSync(join(dirname(path), f), "utf8")), [bytes]);
      assert.equal(await fileAlertBox(path).send(async () => true, NOW), 0, "the next run is well again");
    });

  it("posts nothing while it cannot record what the app took, and posts each alert once afterwards", async () => {
    const path = file();
    fileAlertBox(path).put(alert("a"), NOW);
    // A folder where the new file is written first: no save goes through.
    mkdirSync(`${path}.tmp`);
    const posted: string[] = [];
    const take = async (a: { key: string }) => (posted.push(a.key), true);
    for (let run = 0; run < 3; run++) await assert.rejects(fileAlertBox(path).send(take, NOW + run * 60));
    assert.throws(() => fileAlertBox(path).put(alert("b"), NOW));
    assert.deepEqual(posted, []);
    rmSync(`${path}.tmp`, { recursive: true });
    for (let run = 0; run < 2; run++) assert.equal(await fileAlertBox(path).send(take, NOW + 300), 0);
    assert.deepEqual(posted, ["a"]);
  });
});

describe("the end of a run", () => {
  const end = async (error: unknown, send: () => Promise<number>, delivered = true) => {
    const pings: string[] = [];
    const left = await endRun(error, send, { ping: async (outcome) => (pings.push(outcome), delivered) });
    return [pings, left && (left as Error).message];
  };
  it("tells the monitor of an alert that was not saved or not taken, and of the run's own failure first", async () => {
    assert.deepEqual(await end(null, async () => 0), [["ok"], null]);
    assert.deepEqual(await end(null, async () => Promise.reject(new Error("EACCES"))), [["fail"], "EACCES"]);
    assert.deepEqual(await end(null, async () => 2), [["fail"], "2 alert(s) did not reach the app; posted again on the next run"]);
    assert.deepEqual(await end(null, async () => 0, false), [["ok"], "the heartbeat address is not a monitor's"]);
    assert.deepEqual(await end(new Error("the run"), async () => Promise.reject(new Error("EACCES"))), [["fail"], "the run"]);
  });
});
