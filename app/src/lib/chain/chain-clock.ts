import { SYSVAR_CLOCK_PUBKEY, type Connection } from "@solana/web3.js";
import { programErrorName } from "./program-errors";

/** A read with no answer by now has failed, and the next one may go out. */
export const CLOCK_READ_MS = 3_000;
/** The pause after a failed read. It doubles with each further one, up to `LONGEST_PAUSE_MS`, less up to a quarter at random: pages that lost the rollup together do not come back together. */
const PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 30_000;
/** The device's two clocks drifting apart by more than this is a sleep or a clock that was set; an answer older than this is an old one. */
const SLACK_MS = 2_000;

/**
 * The device's time (unix ms) on its monotonic clock: setting the device's clock does not move it. It stands still while a phone
 * sleeps. For how long ago something happened on this page.
 */
export const deviceNow = (): number => performance.timeOrigin + performance.now();

/** The time (unix seconds) in the chain's own Clock account, the one a program's `Clock::get()` reads. */
export async function readClockAccount(conn: Pick<Connection, "getAccountInfo">): Promise<number> {
  const info = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  if (!info || info.data.length < 40) throw new Error("No Clock account");
  return Number(new DataView(info.data.buffer, info.data.byteOffset).getBigInt64(32, true));
}

/**
 * The chain's time as this page knows it: one read of the chain's clock, run forward on the device's monotonic clock and read
 * again when the page returns from the background or slept without being told. Whether a deadline passed is asked here, never of `Date.now()`:
 * a device's clock decides nothing (ticket 64).
 *
 * Until a read works the page acts anyway and the program decides: `passed` says no, and `now` is the device's clock.
 */
export class ChainClock {
  /** Chain time less `deviceNow()`, ms: the least and the most it can be, and the likeliest. */
  private offset: { least: number; likely: number; most: number } | null = null;
  /** The least `offset` the chain's own stamps leave room for. A sleep only makes the true one larger. */
  private proven = -Infinity;
  private due = true;
  private reading = false;
  /** Reads failed in a row since the last good one or the last wake. */
  private failures = 0;
  /** `deviceNow()` before which no failed read is repeated. */
  private notBefore = 0;
  /** `Date.now()` less `deviceNow()` when the page last knew itself awake. */
  private gap: number | null = null;

  /** `read` gives the chain's time in whole unix seconds; `program` is the address whose refusals `refused` reads. */
  constructor(
    private readonly read: () => Promise<number>,
    private readonly program: string,
  ) {}

  /** The page was in the background: its monotonic clock may have stood still, so the chain's time may be any amount further on. */
  wake(): void {
    this.due = true;
    this.failures = this.notBefore = 0;
    this.gap = Date.now() - deviceNow();
    if (this.offset) this.offset.most = Infinity;
  }

  /**
   * Reads the chain's clock if a read is due, beside the page's work: nothing waits for it. A read that fails stays due, after a
   * pause. Called on every pass, it also notices a sleep that no event told of (a laptop's lid, with the page still visible).
   */
  sync(): void {
    const gap = Date.now() - deviceNow();
    if (this.gap !== null && Math.abs(gap - this.gap) > SLACK_MS) this.wake();
    this.gap ??= gap;
    if (this.due && !this.reading && deviceNow() >= this.notBefore) void this.ask();
  }

  private async ask(): Promise<void> {
    this.reading = true;
    this.due = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const asked = deviceNow();
      const askedAt = Date.now();
      const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("The clock read took too long")), CLOCK_READ_MS)));
      const secs = await Promise.race([this.read(), limit]);
      if (!(secs > 0)) throw new Error("No time in the Clock account");
      const got = deviceNow();
      // The page slept while the answer travelled (one of its clocks may have stood still): the stamp is as old as the sleep. Ask again.
      if (this.due || Math.max(got - asked, Date.now() - askedAt) > CLOCK_READ_MS) {
        this.due = true;
        return;
      }
      // The stamp is whole seconds and was made while the answer travelled: the time is from the stamp to a second and the trip past it.
      const least = secs * 1000 - got;
      const most = least + 1000 + got - asked;
      if (most < Math.max(this.proven, this.offset?.least ?? -Infinity) - SLACK_MS) throw new Error("The Clock account is an old one");
      this.failures = 0;
      this.offset = { least, likely: (least + most) / 2, most };
    } catch {
      this.due = true;
      this.notBefore = deviceNow() + Math.min(LONGEST_PAUSE_MS, PAUSE_MS * 2 ** this.failures++) * (0.75 + Math.random() / 4);
    } finally {
      this.reading = false;
      clearTimeout(timer);
    }
  }

  /** Whether the chain's own time is known, by a read or a refusal. */
  get known(): boolean {
    return this.offset !== null;
  }

  /** The chain's time now, unix ms, to within about a second; the device's own time until the chain's is known. */
  now(): number {
    return this.offset ? deviceNow() + this.offset.likely : Date.now();
  }

  /** How far the chain's time is ahead of `Date.now()`, ms (0 until it is known). */
  aheadMs(): number {
    return this.offset ? this.now() - Date.now() : 0;
  }

  /** Another estimate of the chain's time (unix ms), held to what the chain's own clock allows. */
  hold(ms: number): number {
    if (!this.offset) return ms;
    return deviceNow() + Math.min(this.offset.most, Math.max(this.offset.least, ms - deviceNow()));
  }

  /** True only when the chain is certainly past `deadline` (unix seconds; its own second still counts). Never on the device's word. */
  passed(deadline: number): boolean {
    return !!this.offset && Math.floor((deviceNow() + this.offset.least) / 1000) > deadline;
  }

  /** Whether to send a claim that is open once `deadline` passed. The program refuses an early one, so the device's word will do while reads fail. */
  claimable(deadline: number): boolean {
    return this.passed(deadline) || (this.failures > 0 && Date.now() / 1000 > deadline);
  }

  /** The page just received something the chain made at `secs` (unix seconds) or later: its time is no earlier. An answer that says otherwise was an old one. */
  atLeast(secs: number): void {
    const least = secs * 1000 - deviceNow();
    if (least > this.proven) this.proven = least;
    if (!this.offset || !(least > this.offset.least)) return;
    const old = least > this.offset.most;
    this.offset = { least, likely: old ? least + 500 : Math.max(this.offset.likely, least), most: old ? Infinity : this.offset.most };
    if (old) this.due = true;
  }

  /** Whether `e` is the program refusing a step because the start window ending at `deadline` is over: the chain's own word for the time. */
  refused(e: unknown, deadline: number): boolean {
    if (programErrorName(e, this.program) !== "StartWindowPassed") return false;
    const least = (deadline + 1) * 1000 - deviceNow();
    if (!this.offset || this.offset.least < least) this.offset = { least, likely: Math.max(least, this.offset?.likely ?? least), most: Infinity };
    return true;
  }
}

/** Has `clock` read again whenever the page returns from the background. Returns the function that stops it. */
export function wakeOnReturn(clock: ChainClock, page: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener"> | undefined = typeof document === "undefined" ? undefined : document): () => void {
  const onVisible = () => {
    if (page?.visibilityState === "visible") clock.wake();
  };
  page?.addEventListener("visibilitychange", onVisible);
  return () => page?.removeEventListener("visibilitychange", onVisible);
}
