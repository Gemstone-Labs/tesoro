import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { RECOMMIT_AFTER_SECS, lostCommit } from "./recommit.ts";

const k = () => Keypair.generate().publicKey;
const T0 = 1_800_000_000;
const DONE = 2;

describe("a result that is on the rollup and not on base", () => {
  const [ana, other] = [k(), k()];
  const slot = (tesoroMatch = ana, state = DONE) => ({ state, tesoroMatch, epoch: 4, at: T0 });
  const live = (over: { dirty?: boolean; ring?: ReturnType<typeof slot>[] } = {}) => ({ dirty: false, ring: [slot(other), slot()], ...over });

  it("is sent again once its commit had time to arrive, and at once when the Sponsor could not pay the first", () => {
    assert.equal(lostCommit(live(), { ring: [slot(other)] }, ana, T0 + RECOMMIT_AFTER_SECS - 1), "sent");
    assert.equal(lostCommit(live(), { ring: [slot(other)] }, ana, T0 + RECOMMIT_AFTER_SECS), "unsent");
    assert.equal(lostCommit(live(), null, ana, T0 + RECOMMIT_AFTER_SECS), "unsent");
    assert.equal(lostCommit(live({ dirty: true }), null, ana, T0), "unsent");
  });

  it("is left alone when base holds it, or when the Match has no result yet", () => {
    assert.equal(lostCommit(live({ dirty: true }), { ring: [slot()] }, ana, T0 + 900), null);
    assert.equal(lostCommit(live({ dirty: true, ring: [slot(other), slot(ana, 1)] }), null, ana, T0 + 900), null);
  });
});
