import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { buildRecorded, matchBuild, type GameBuild } from "./build.ts";

const game = Keypair.generate().publicKey;
const build = (over: Partial<GameBuild> = {}): GameBuild => ({ game, recordedSlot: 50n, number: 3, listedUntil: 0, deploySlot: 50n, ...over });

describe("a Game's recorded build", () => {
  it("is current only when the record names the program's deploy slot and a build was ever recorded", () => {
    assert.equal(buildRecorded(build()), true);
    assert.equal(buildRecorded(build({ deploySlot: 60n })), false);
    assert.equal(buildRecorded(build({ number: 0 })), false, "registered, never hashed");
    assert.equal(buildRecorded(build({ deploySlot: null })), false);
  });
});

describe("a Match's build, as tesoro_core's GameRecord::build_since decides it", () => {
  const opened = { slot: 50n, number: 3 };
  it("same: nothing was deployed or extended since it opened, whatever the record says", () => {
    assert.equal(matchBuild(build(), opened), "same");
    assert.equal(matchBuild(build({ recordedSlot: 40n, number: 2 }), opened), "same");
  });
  it("not recorded: the deploy slot moved and the record does not name it yet", () => {
    assert.equal(matchBuild(build({ deploySlot: 60n }), opened), "not-recorded");
    assert.equal(matchBuild(build({ deploySlot: 60n, recordedSlot: 55n, number: 4 }), opened), "not-recorded");
  });
  it("same after an extension was recorded: the slot moved, the build number did not", () => {
    assert.equal(matchBuild(build({ deploySlot: 60n, recordedSlot: 60n }), opened), "same");
  });
  it("changed after an upgrade was recorded: another build number", () => {
    assert.equal(matchBuild(build({ deploySlot: 60n, recordedSlot: 60n, number: 4 }), opened), "changed");
  });
  it("changed when the program is gone, unless the Match opened with none", () => {
    assert.equal(matchBuild(build({ deploySlot: null }), opened), "changed");
    assert.equal(matchBuild(build({ deploySlot: null }), { slot: 0n, number: 0 }), "same");
  });
});
