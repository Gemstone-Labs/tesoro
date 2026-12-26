import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileAlertBox } from "./alert-box.ts";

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

  it("starts afresh on a file it cannot read", () => {
    const path = file();
    writeFileSync(path, "{");
    assert.equal(fileAlertBox(path).put(alert("a"), NOW), true);
  });
});
