/**
 * Counters the relayer's limits and its exit reserve live in. One interface so tests run in memory and production uses
 * Postgres (./supabase-store.ts): a serverless host runs many instances, and a limit that only one of them can see is
 * not a limit.
 */
import { randomUUID } from "node:crypto";
import type { ClosureRef, ClosureStore, CompletionInput, CompletionJournal, CompletionStore, HoldSeed, ReservationRef } from "./completion.ts";

/** A limit an admission must be under: refused with `code` when the window's count of `key` has reached `max`. */
export interface AdmitCheck {
  key: string;
  max: number;
  windowMs: number;
  code: string;
}
/** A limit an admission takes `cost` of: refused with `code` when the window would pass `max`. */
export interface AdmitTake extends AdmitCheck {
  cost: number;
}

export interface UsageStore extends CompletionStore, ClosureStore {
  /** Adds `cost` to the window of `key` when that stays within `max`; false (and nothing added) otherwise. */
  take(key: string, cost: number, max: number, windowMs: number, now: number): Promise<boolean>;
  /** Gives back a `take` whose action did not happen. */
  refund(key: string, cost: number, now: number): Promise<void>;
  /** Adds to a counter even over its max (a failure or a cycle that already happened); returns the window total. */
  add(key: string, cost: number, windowMs: number, now: number): Promise<number>;
  /** The window total of `key`. */
  used(key: string, windowMs: number, now: number): Promise<number>;
  /** Everything held for exits right now. */
  held(): Promise<bigint>;
  /**
   * An admission's limits in one step: every check, then every take in order. Returns null when all fit, else the code of the
   * first that did not, and then nothing is taken. Rows are locked in the order given.
   */
  admit(checks: AdmitCheck[], takes: AdmitTake[], now: number): Promise<string | null>;
}

export class MemoryUsageStore implements UsageStore {
  private readonly windows = new Map<string, { start: number; used: number }>();
  private readonly holds = new Map<string, bigint>();
  private readonly generations = new Map<string, string>();
  private readonly seeds = new Map<string, HoldSeed>();
  private checked = 0;
  private readonly checkedAt = new Map<string, number>();
  private readonly inputs = new Map<string, string>();
  private readonly retried = new Set<string>();
  private readonly origins = new Map<string, string>();
  private readonly journals = new Map<string, CompletionJournal>();

  private current(key: string, windowMs: number, now: number) {
    const w = this.windows.get(key);
    if (!w || now - w.start >= windowMs) {
      const fresh = { start: now, used: 0 };
      this.windows.set(key, fresh);
      return fresh;
    }
    return w;
  }
  private takeNow(key: string, cost: number, max: number, windowMs: number, now: number) {
    const w = this.current(key, windowMs, now);
    if (w.used + cost > max) return false;
    w.used += cost;
    return true;
  }
  async take(key: string, cost: number, max: number, windowMs: number, now: number) {
    return this.takeNow(key, cost, max, windowMs, now);
  }
  async refund(key: string, cost: number) {
    const w = this.windows.get(key);
    if (w) w.used = Math.max(0, w.used - cost);
  }
  async add(key: string, cost: number, windowMs: number, now: number) {
    const w = this.current(key, windowMs, now);
    w.used += cost;
    return w.used;
  }
  private usedNow(key: string, windowMs: number, now: number) {
    const w = this.windows.get(key);
    return w && now - w.start < windowMs ? w.used : 0;
  }
  async used(key: string, windowMs: number, now: number) {
    return this.usedNow(key, windowMs, now);
  }
  /** With no await inside, like the one transaction of the Postgres store: another admission cannot run in between. */
  async admit(checks: AdmitCheck[], takes: AdmitTake[], now: number) {
    for (const c of checks) if (this.usedNow(c.key, c.windowMs, now) >= c.max) return c.code;
    const before = new Map<string, { start: number; used: number } | undefined>();
    for (const t of takes) {
      if (!before.has(t.key)) before.set(t.key, this.windows.has(t.key) ? { ...this.windows.get(t.key)! } : undefined);
      if (!this.takeNow(t.key, t.cost, t.max, t.windowMs, now)) {
        for (const [key, w] of before) if (w) this.windows.set(key, w); else this.windows.delete(key);
        return t.code;
      }
    }
    return null;
  }
  async hold(key: string, lamports: bigint) {
    if (this.holds.has(key)) return false;
    this.holds.set(key, lamports);
    this.generations.set(key, randomUUID());
    return true;
  }
  private drop(key: string) {
    this.holds.delete(key);
    this.generations.delete(key);
    this.seeds.delete(key);
    this.checkedAt.delete(key);
  }
  async release(key: string) {
    const v = this.holds.get(key) ?? 0n;
    this.drop(key);
    return v;
  }

  async closureCandidates(limit = 50): Promise<ClosureRef[]> {
    const live = [...this.seeds.keys()].filter((k) => this.holds.has(k)).sort((a, b) => (this.checkedAt.get(a) ?? 0) - (this.checkedAt.get(b) ?? 0)).slice(0, limit);
    for (const k of live) this.checkedAt.set(k, ++this.checked);
    return live.map((key) => ({ key, generation: this.generations.get(key)!, seed: this.seeds.get(key)! }));
  }

  async releaseClosed(ref: ReservationRef) {
    if (this.generations.get(ref.key) !== ref.generation) return false;
    this.drop(ref.key);
    return true;
  }
  async held() {
    let sum = 0n;
    for (const v of this.holds.values()) sum += v;
    return sum;
  }

  async prepareCompletion(input: CompletionInput) {
    const old = this.journals.get(input.signature);
    if (old) {
      if (this.inputs.get(input.signature) !== JSON.stringify(input) || old.state === "failed") throw new Error("Conflicting or failed sponsor transaction");
      this.retried.add(input.signature);
      return false;
    }
    const keys = [...new Set([...input.creates, ...input.ensures])];
    for (const key of keys) {
      if (input.creates.includes(key) && this.holds.has(key)) throw new Error("Reservation already exists; reconcile its close before reuse");
      // fenced by a pending close, and by a pending origin that did not create the hold (a join: its failure would drop the hold under this one)
      const origin = this.journals.get(this.origins.get(key) ?? "");
      if (origin?.state === "pending" && !origin.creates.includes(key)) throw new Error("Reservation has an unresolved transaction");
      if ([...this.journals.values()].some((j) => j.state === "pending" && j.closes.some((r) => r.key === key && r.generation === this.generations.get(key)))) throw new Error("Reservation has an unresolved transaction");
    }
    const acquired = [];
    for (const key of keys) {
      if (!this.holds.has(key)) {
        const generation = randomUUID();
        this.holds.set(key, BigInt(input.reserve));
        this.generations.set(key, generation);
        const seed = input.seeds?.[key];
        if (seed) this.seeds.set(key, seed);
        this.origins.set(key, input.signature);
        acquired.push({ key, generation });
      }
    }
    const closes = input.closes.flatMap((key) => this.holds.has(key) ? [{ key, generation: this.generations.get(key)! }] : []);
    this.inputs.set(input.signature, JSON.stringify(input));
    this.journals.set(input.signature, { ...input, acquired, closes, state: "pending" });
    return true;
  }

  async finishCompletion(signature: string, success: boolean, preflight = false) {
    const j = this.journals.get(signature);
    if (!j) throw new Error("Unknown sponsor transaction");
    if (j.state !== "pending") return;
    if (preflight && this.retried.has(signature)) return;
    for (const r of success ? j.closes : j.acquired) {
      if (this.generations.get(r.key) === r.generation) this.drop(r.key);
    }
    j.state = success ? "succeeded" : "failed";
  }

  async pendingCompletions(limit = 50) {
    const pending = [...this.journals.values()].filter((j) => j.state === "pending").slice(0, limit);
    for (const j of pending) this.retried.add(j.signature);
    return pending;
  }
}
