/**
 * What the relayer is willing to spend, and on whom. Admissions (new Accounts, Matches, purchases) are limited per Account,
 * per Account pair and per day, counted when they are sent; failed transactions and repeated cycles count against the Account.
 * Profile saves and a Game's plain steps have a daily cost, and like admissions leave the SOL kept for exits alone. Exits
 * (a Game's finalize and refunds, closes, cash-outs) are never limited by any of this: they are
 * authorised by the obligation, and their fees come out of the balance the admissions had to leave untouched.
 *
 * The numbers are starting values; the founder sets the final ones before mainnet (spec "Open", sponsor limits).
 */
import { RuleError, type Plan } from "./rules";
import type { AdmitCheck, AdmitTake, UsageStore } from "./store";

const DAY = 24 * 60 * 60 * 1000;
const LIFETIME = 100 * 365 * DAY;

export interface Limits {
  /** Admissions an Account may start per day. */
  accountPerDay: number;
  /** Matches one pair of Accounts may start per day (join_match). */
  pairPerDay: number;
  /** Admissions across all Accounts per day. */
  globalPerDay: number;
  /** Lamports an Account may cost the relayer for good per day (fees and rent never returned), so a Player who plays every day keeps free entries. */
  accountSunkPerDay: number;
  /** Transactions of an Account that failed, per day, before admissions stop. */
  failuresPerDay: number;
  /**
   * Failed transactions per day after which an Account's exits are no longer sponsored (it pays its own fee). Exits have
   * no other quota, so this is what stops someone from burning the relayer's SOL on exits that fail on chain; it is far
   * above what a Player who is not attacking ever reaches.
   */
  exitFailuresPerDay: number;
  /** Exits that undo an admission (cancel, refund) per day, before admissions stop. */
  cyclesPerDay: number;
  /** Calls to build a finish, a table request or another exit per Account per day (stops build spam on exits). */
  buildsPerDay: number;
  /**
   * Admissions built per Account per day, sent or not. Only a sent one counts against `accountPerDay`, so this is what limits
   * building: a build costs the server its reads, and a built join holds a table until it is sent or its lease ends.
   */
  admissionBuildsPerDay: number;
  /**
   * Tables an Account may hold per day for joins it never sends (each for `BUILD_LEASE_MS`), across all Games. A sent join gives
   * its place back. Past this a join is still built, without its table: the page asks for that once the join confirmed.
   */
  unsentTablesPerDay: number;
  /** Profile saves the relayer pays for per Account per day. */
  profileSavesPerDay: number;
  /**
   * Lamports an Account may cost the relayer per day in profile saves and a Game's plain steps (`continue`). No Match needs one
   * to finish, to be refunded or to be left: those are exits, which this never counts.
   */
  continueCostPerAccount: number;
  /** The same across all Accounts per day. */
  continueCostPerDay: number;
  /** Game steps (finalize, refund_untabled) the relayer may send per Match: it fronts a receipt's rent for each, so a page cannot repeat them. */
  gameStepsPerMatch: number;
  /** Game steps that front a receipt's rent, across all Players per day (the keeper's sweep returns the rent within 14 days). */
  rentExitsPerDay: number;
  /** Lamports held per obligation to pay for its exits. */
  completionReserve: bigint;
  /** The balance admissions must leave alone, on top of the exit holds. */
  floor: bigint;
  /** Sponsored new Accounts per signed-in user (Privy user id), ever (ticket 18c; the founder may change the gate). */
  onboardPerUser: number;
  /** Sponsored new Accounts across all users per day. */
  onboardPerDay: number;
  /** The day's count at which the relayer's operators are mailed (once a day). */
  onboardAlertAt: number;
}

export const DEFAULT_LIMITS: Limits = {
  accountPerDay: 60,
  pairPerDay: 10,
  globalPerDay: 20_000,
  accountSunkPerDay: 50_000_000,
  failuresPerDay: 20,
  exitFailuresPerDay: 50,
  cyclesPerDay: 20,
  buildsPerDay: 2_000,
  admissionBuildsPerDay: 300,
  // 15 minutes of one table a day.
  unsentTablesPerDay: 10,
  // A profile save costs 10,200 lamports of fees and a plain Game step 10,400; a whole Match was measured at 20,800 to 88,140.
  profileSavesPerDay: 10,
  // 10 profile saves (102,000) and 38 plain steps, or the fees of 5 whole Matches at the highest measure.
  continueCostPerAccount: 500_000,
  // 9,800 profile saves: five for each of 2,000 daily Players.
  continueCostPerDay: 100_000_000,
  gameStepsPerMatch: 3,
  rentExitsPerDay: 2_000,
  completionReserve: 300_000n,
  floor: 500_000_000n,
  onboardPerUser: 1,
  onboardPerDay: 500,
  onboardAlertAt: 400,
};

export interface Clock {
  now: number;
}

const k = {
  account: (a: string) => `acct:${a}`,
  pair: (p: string) => `pair:${p}`,
  global: () => "global",
  sunk: (a: string) => `sunk:${a}`,
  fail: (a: string) => `fail:${a}`,
  cycle: (a: string) => `cycle:${a}`,
  profile: (a: string) => `profile:${a}`,
  cont: (a: string) => `cont:${a}`,
  contAll: () => "cont:all",
  unsent: (a: string) => `unsent:${a}`,
  gaveBack: (holder: string) => `gave-back:${holder}`,
  sent: (signature: string) => `sent:${signature}`,
  /** One sponsored Account per user: the Privy user id, or the address where there is no Privy (local dev). */
  onboardUser: (u: string) => `v2:onboard-user:${u}`,
  onboardDay: () => "onboard-day",
  onboardAlert: () => "onboard-alert",
};

/** What a transaction takes from the day's limits when it is sent. Travels in the build's signed meta, so it is JSON-safe. */
export type Quota =
  | {
      kind: "admission";
      /** The pair counter of a join. */
      pair: string | null;
      /** Lamports it costs the relayer for good. */
      sunk: number;
    }
  | { kind: "continue"; profile: boolean; /** Lamports of network fee. */ fee: number };

/** The quota of a plan whose network fee is `fee`; null for an exit, which has none. A new Profile's rent is repaid by core, so only its fee counts. */
export function quotaOf(plan: Pick<Plan, "class" | "names" | "pair" | "spend">, fee: bigint): Quota | null {
  if (plan.class === "exit") return null;
  if (plan.class === "continue") return { kind: "continue", profile: plan.names.includes("set_profile"), fee: Number(fee) };
  return { kind: "admission", pair: plan.pair?.toBase58() ?? null, sunk: Number(plan.spend.sunk) };
}

export interface Admission {
  /** Gives back the quota of a transaction that was never broadcast. Does nothing, and says false, while another copy of it is on its way. */
  undo(): Promise<boolean>;
}

/** What an admission's refusal says, by the code of the limit that stopped it. */
const ADMIT_REFUSALS: Record<string, string> = {
  "too-many-failures": "Too many failed transactions today. Try again tomorrow.",
  "too-many-cycles": "Too many cancelled entries today. Try again tomorrow.",
  "account-limit": "Today's limit for free transactions is used up for this Account.",
  "pair-limit": "These two Accounts have played enough Matches today.",
  "cost-limit": "This Account's free transactions for today are used up. Try again tomorrow.",
  "global-limit": "Free transactions are paused for today.",
  rebuild: "That transaction did not go through. Try again.",
};

function quotaLimits(limits: Limits, quota: Quota, player: string): { checks: AdmitCheck[]; takes: AdmitTake[] } {
  if (quota.kind === "continue") {
    return {
      checks: [],
      takes: [
        ...(quota.profile ? [{ key: k.profile(player), cost: 1, max: limits.profileSavesPerDay, windowMs: DAY, code: "account-limit" }] : []),
        { key: k.cont(player), cost: quota.fee, max: limits.continueCostPerAccount, windowMs: DAY, code: "cost-limit" },
        { key: k.contAll(), cost: quota.fee, max: limits.continueCostPerDay, windowMs: DAY, code: "global-limit" },
      ],
    };
  }
  return {
    checks: [
      { key: k.fail(player), max: limits.failuresPerDay, windowMs: DAY, code: "too-many-failures" },
      { key: k.cycle(player), max: limits.cyclesPerDay, windowMs: DAY, code: "too-many-cycles" },
    ],
    // The day's shared counter comes last: it is the row every admission locks.
    takes: [
      { key: k.account(player), cost: 1, max: limits.accountPerDay, windowMs: DAY, code: "account-limit" },
      ...(quota.pair ? [{ key: k.pair(quota.pair), cost: 1, max: limits.pairPerDay, windowMs: DAY, code: "pair-limit" }] : []),
      { key: k.sunk(player), cost: quota.sunk, max: limits.accountSunkPerDay, windowMs: DAY, code: "cost-limit" },
      { key: k.global(), cost: 1, max: limits.globalPerDay, windowMs: DAY, code: "global-limit" },
    ].filter((t) => t.cost !== 0),
  };
}

const refusal = (code: string) => new RuleError(code, ADMIT_REFUSALS[code]);

/** Refuses a build whose transaction would not fit the day's limits. Takes nothing: `admit` does, when it is sent. */
export async function checkQuota(store: UsageStore, limits: Limits, quota: Quota, player: string, now: number): Promise<void> {
  const { checks, takes } = quotaLimits(limits, quota, player);
  // A check refuses at its max, a take past it.
  const full = takes.map(({ cost, max, ...t }) => ({ ...t, max: max - cost + 1 }));
  const refused = await store.admit([...checks, ...full], [], now);
  if (refused) throw refusal(refused);
}

/**
 * The states of a sent transaction's own counter, which only grows: `SENT` once its quota is taken, one more for each further
 * copy submitted, and `2 * SENT` once the quota was given back. Each step is one atomic store call that a maximum refuses when
 * the counter is past the state it needs, so a copy on its way and the return of the quota exclude each other.
 */
const SENT = 1_000;

/**
 * Takes the quota of a transaction about to be sent, or throws a RuleError that says which limit stopped it. All limits are
 * checked and taken in one store call, so a refusal takes nothing. A further copy of the same transaction (`signature`) takes
 * nothing: the chain runs it once.
 */
export async function admit(store: UsageStore, limits: Limits, quota: Quota, player: string, signature: string, now: number): Promise<Admission> {
  const { checks, takes } = quotaLimits(limits, quota, player);
  const sent = { key: k.sent(signature), windowMs: DAY };
  const refused = await store.admit(checks, [{ ...sent, cost: SENT, max: SENT, code: "already-sent" }, ...takes], now);
  if (refused === "already-sent") {
    if (!(await store.take(sent.key, 1, 2 * SENT - 1, DAY, now))) throw refusal("rebuild");
    return { undo: async () => false };
  }
  if (refused) throw refusal(refused);
  return {
    undo: async () => {
      const kept = await store.admit([], [{ ...sent, cost: SENT, max: 2 * SENT, code: "copy-on-its-way" }, ...takes.map((t) => ({ ...t, cost: -t.cost, max: Number.MAX_SAFE_INTEGER }))], now);
      return kept === null;
    },
  };
}

/** Counts a table about to be held for a join of `player`; false when the day's places are gone. */
export const takeTablePlace = (store: UsageStore, limits: Limits, player: string, now: number) => store.take(k.unsent(player), 1, limits.unsentTablesPerDay, DAY, now);
/** The build ended without that table. */
export const returnTablePlace = (store: UsageStore, player: string, now: number) => store.refund(k.unsent(player), 1, now);
/** The join holding the table as `holder` was sent. Counts once, however often its page or its transaction comes back. */
export async function settleTablePlace(store: UsageStore, player: string, holder: string, now: number): Promise<void> {
  await store.admit([], [
    { key: k.gaveBack(holder), cost: 1, max: 1, windowMs: DAY, code: "given-back" },
    { key: k.unsent(player), cost: -1, max: Number.MAX_SAFE_INTEGER, windowMs: DAY, code: "given-back" },
  ], now);
}

/** Whether a copy of an admission was sent and not given back: it is on its way, or it landed. */
export async function sentAlready(store: UsageStore, signature: string, now: number): Promise<boolean> {
  const state = await store.used(k.sent(signature), DAY, now);
  return state >= SENT && state < 2 * SENT;
}

export const onboardUserOf = (sub: string | null, address: string) => k.onboardUser(sub ?? `addr:${address}`);

/** Refuses (before anything is built) a user who already had a sponsored Account, or a day past the cap. Takes nothing. */
export async function checkOnboarding(store: UsageStore, limits: Limits, userKey: string, now: number): Promise<void> {
  if ((await store.used(userKey, LIFETIME, now)) >= limits.onboardPerUser) throw new RuleError("account-limit", "You already got a free Account. Add some SOL to create another.");
  if ((await store.used(k.onboardDay(), DAY, now)) >= limits.onboardPerDay) throw new RuleError("global-limit", "New free Accounts are paused for today.");
}

/** Takes the user's slot and the day's, at submit time so a build that is never sent costs nothing. Returns what to give back. */
export async function takeOnboarding(store: UsageStore, limits: Limits, userKey: string, now: number): Promise<() => Promise<void>> {
  if (!(await store.take(userKey, 1, limits.onboardPerUser, LIFETIME, now))) throw new RuleError("account-limit", "You already got a free Account. Add some SOL to create another.");
  if (!(await store.take(k.onboardDay(), 1, limits.onboardPerDay, DAY, now))) {
    await store.refund(userKey, 1, now);
    throw new RuleError("global-limit", "New free Accounts are paused for today.");
  }
  return async () => {
    await store.refund(userKey, 1, now);
    await store.refund(k.onboardDay(), 1, now);
  };
}

/** True once per day, when the day's sponsored Accounts reach the alert level. */
export async function onboardingAlertDue(store: UsageStore, limits: Limits, now: number): Promise<number | null> {
  const used = await store.used(k.onboardDay(), DAY, now);
  if (used < limits.onboardAlertAt) return null;
  return (await store.take(k.onboardAlert(), 1, 1, DAY, now)) ? used : null;
}

/** Whether `player` has failed too many transactions today to be sponsored on exits. */
export async function exitsBlocked(store: UsageStore, limits: Limits, player: string, now: number): Promise<boolean> {
  return (await store.used(k.fail(player), DAY, now)) >= limits.exitFailuresPerDay;
}

/** A transaction of `player` failed after it was admitted. */
export const recordFailure = (store: UsageStore, player: string, now: number) => store.add(k.fail(player), 1, DAY, now);
/** `player` undid an admission (a refunded Match). */
export const recordCycle = (store: UsageStore, player: string, now: number) => store.add(k.cycle(player), 1, DAY, now);

export interface Balance {
  /** Spendable lamports in the relayer account. */
  lamports: bigint;
  /** Held for exits right now. */
  held: bigint;
}

/** Whether an admission (or a `continue`) that can cost `fronted` plus `reserve` more may go ahead, keeping the floor and every exit hold. */
export function admissionFits(limits: Limits, b: Balance, fronted: bigint, reserve: bigint): boolean {
  return b.lamports - b.held - limits.floor >= fronted + reserve;
}

/** A Game step fronts a receipt's rent as well as the fee: it may spend only what the exit holds do not already promise. */
export function rentExitFits(b: Balance, cost: bigint): boolean {
  return b.lamports - b.held >= cost;
}

/** Exits need only the fee: the floor and the holds exist so that this is always true. */
export function exitFits(b: Balance, fee: bigint): boolean {
  return b.lamports >= fee;
}
