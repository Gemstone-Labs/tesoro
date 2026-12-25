import { describe, expect, it } from "vitest";
import { checkOnboarding, onboardUserOf, takeOnboarding, admissionFits, admit as send, checkQuota, DEFAULT_LIMITS, exitFits, quotaOf, recordCycle, recordFailure, type Limits } from "./policy";
import { key } from "./fixtures";
import { MATCH_SUNK, type Plan } from "./rules";
import { MemoryUsageStore } from "./store";

const plan = (over: Partial<Plan> = {}): Plan => ({ kind: "core", names: ["open_match"], class: "admission", spend: { refundable: 10n, sunk: 100n }, cu: 1, obligations: [], pair: null, signers: [], seatSigners: [], playerSigns: false, entries: [], opens: [], onboarding: false, invite: false, noGemas: false, ...over });
const limits = (over: Partial<Limits> = {}): Limits => ({ ...DEFAULT_LIMITS, ...over });
const DAY = 24 * 3600 * 1000;
let sent = 0;
/** Sends a transaction of its own for `p`. */
const admit = (s: MemoryUsageStore, l: Limits, p: Plan, player: string, now: number) => send(s, l, quotaOf(p, 0n)!, player, `tx${sent++}`, now);
const refusal = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });

describe("admission limits", () => {
  it("per Account per day, then a new day", async () => {
    const s = new MemoryUsageStore();
    const l = limits({ accountPerDay: 2 });
    await admit(s, l, plan(), "a", 0);
    await admit(s, l, plan(), "a", 1);
    await refusal(admit(s, l, plan(), "a", 2), "account-limit");
    await admit(s, l, plan(), "b", 2);
    await admit(s, l, plan(), "a", DAY + 5);
  });
  it("per pair, whoever opens it", async () => {
    const s = new MemoryUsageStore();
    const l = limits({ pairPerDay: 1 });
    const pair = key();
    await admit(s, l, plan({ pair }), "a", 0);
    await refusal(admit(s, l, plan({ pair }), "b", 1), "pair-limit");
    await admit(s, l, plan({ pair: key() }), "b", 1);
  });
  it("across all Accounts per day", async () => {
    const s = new MemoryUsageStore();
    const l = limits({ globalPerDay: 2 });
    await admit(s, l, plan(), "a", 0);
    await admit(s, l, plan(), "b", 0);
    await refusal(admit(s, l, plan(), "c", 0), "global-limit");
  });
  it("per day: what an Account costs for good, so a Player who plays every day keeps free entries", async () => {
    const s = new MemoryUsageStore();
    const l = limits({ accountSunkPerDay: 250 });
    await admit(s, l, plan(), "a", 0);
    await admit(s, l, plan(), "a", 0);
    await refusal(admit(s, l, plan(), "a", DAY - 1), "cost-limit");
    await admit(s, l, plan(), "a", DAY);
  });
  it("by default, the day's cost budget outlasts the day's Match entries (phone check 2026-11-09: free entries ran out after 16)", async () => {
    const s = new MemoryUsageStore();
    const entry = plan({ spend: { refundable: 0n, sunk: MATCH_SUNK } });
    for (let i = 0; i < DEFAULT_LIMITS.accountPerDay; i++) await admit(s, DEFAULT_LIMITS, entry, "a", i);
    await refusal(admit(s, DEFAULT_LIMITS, entry, "a", DEFAULT_LIMITS.accountPerDay), "account-limit");
  });
  it("a refusal gives back what the earlier limits took", async () => {
    const s = new MemoryUsageStore();
    const l = limits({ accountPerDay: 5, globalPerDay: 1 });
    await admit(s, l, plan(), "a", 0);
    await refusal(admit(s, l, plan(), "b", 1), "global-limit");
    expect(await s.used("acct:b", DAY, 1)).toBe(0);
  });
  it("two admissions of one Account at once: a refusal never gives back what the other took", async () => {
    const s = new MemoryUsageStore();
    const l = limits({ pairPerDay: 1 });
    const [ben, carol] = [key(), key()];
    await admit(s, l, plan({ pair: ben }), "b", 0);
    const results = await Promise.allSettled([admit(s, l, plan({ pair: ben }), "a", 1), admit(s, l, plan({ pair: carol }), "a", 1)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    expect(await s.used("acct:a", DAY, 1)).toBe(1);
    expect(await s.used("global", DAY, 1)).toBe(2);
  });
  it("undo gives the quota back when the transaction was never sent", async () => {
    const s = new MemoryUsageStore();
    const l = limits({ accountPerDay: 1 });
    const a = await admit(s, l, plan(), "a", 0);
    await a.undo();
    await admit(s, l, plan(), "a", 1);
  });
  it("a build is refused exactly when the send would be, and takes nothing", async () => {
    const pair = key();
    const cases: [Partial<Limits>, string][] = [[{ accountPerDay: 1 }, "account-limit"], [{ pairPerDay: 1 }, "pair-limit"], [{ accountSunkPerDay: 199 }, "cost-limit"], [{ globalPerDay: 1 }, "global-limit"]];
    for (const [over, code] of cases) {
      const s = new MemoryUsageStore();
      const quota = quotaOf(plan({ pair }), 0n)!;
      await checkQuota(s, limits(over), quota, "a", 0);
      await checkQuota(s, limits(over), quota, "a", 0);
      await admit(s, limits(over), plan({ pair }), "a", 0);
      await refusal(checkQuota(s, limits(over), quota, "a", 0), code);
      await refusal(admit(s, limits(over), plan({ pair }), "a", 0), code);
    }
    const s = new MemoryUsageStore();
    await admit(s, limits({ accountSunkPerDay: 200 }), plan(), "a", 0);
    await checkQuota(s, limits({ accountSunkPerDay: 200 }), quotaOf(plan(), 0n)!, "a", 0);
  });
  it("failures and cancel cycles stop further admissions, not exits", async () => {
    const s = new MemoryUsageStore();
    const l = limits({ failuresPerDay: 2, cyclesPerDay: 1 });
    await recordFailure(s, "a", 0);
    await admit(s, l, plan(), "a", 1);
    await recordFailure(s, "a", 2);
    await refusal(admit(s, l, plan(), "a", 3), "too-many-failures");
    await recordCycle(s, "b", 0);
    await refusal(admit(s, l, plan(), "b", 1), "too-many-cycles");
    await admit(s, l, plan(), "c", 1);
  });
});

it("the defaults: ten profile saves fit an Account's day, and five for each of 2,000 Players nearly fit everyone's", () => {
  const save = quotaOf(plan({ class: "continue", names: ["set_profile"] }), 10_200n);
  expect(save).toEqual({ kind: "continue", profile: true, fee: 10_200 });
  expect(DEFAULT_LIMITS.profileSavesPerDay * 10_200).toBeLessThan(DEFAULT_LIMITS.continueCostPerAccount);
  expect(Math.floor(DEFAULT_LIMITS.continueCostPerDay / 10_200)).toBe(9_803);
  expect(quotaOf(plan({ class: "exit", names: ["refund_match"] }), 10_200n)).toBeNull();
});

describe("the balance", () => {
  const l = limits({ floor: 1_000n });
  it("an admission leaves the floor and every exit hold alone", () => {
    expect(admissionFits(l, { lamports: 10_000n, held: 4_000n }, 4_000n, 1_000n)).toBe(true);
    expect(admissionFits(l, { lamports: 10_000n, held: 4_000n }, 4_001n, 1_000n)).toBe(false);
  });
  it("an exit only needs its fee, even when the holds exceed the balance", () => {
    expect(exitFits({ lamports: 6_000n, held: 90_000n }, 5_000n)).toBe(true);
    expect(exitFits({ lamports: 4_999n, held: 0n }, 5_000n)).toBe(false);
  });
});

describe("the exit hold ledger", () => {
  it("holds once per obligation and frees it", async () => {
    const s = new MemoryUsageStore();
    expect(await s.hold("m1", 300n)).toBe(true);
    expect(await s.hold("m1", 300n)).toBe(false);
    await s.hold("m2", 200n);
    expect(await s.held()).toBe(500n);
    expect(await s.release("m1")).toBe(300n);
    expect(await s.release("m1")).toBe(0n);
    expect(await s.held()).toBe(200n);
  });
});

it("a returning identity gets exactly one v2 Account without changing its old counter", async () => {
  const store = new MemoryUsageStore();
  const old = "onboard-user:ana";
  await takeOnboarding(store, limits(), old, 0);
  const current = onboardUserOf("ana", "wallet");
  await checkOnboarding(store, limits(), current, DAY);
  await takeOnboarding(store, limits(), current, DAY);
  await refusal(takeOnboarding(store, limits(), onboardUserOf("ana", "another"), DAY), "account-limit");
  expect(await store.used(old, 36500 * DAY, DAY)).toBe(1);
});
