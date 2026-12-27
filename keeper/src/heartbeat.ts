/**
 * Dead-keeper monitor. After each run the keeper pings a URL (healthchecks.io style); an external monitor mails the
 * founders when the pings stop. `/fail` is appended for a run that failed. A ping never throws and never stops a run, but a
 * run whose ping did not arrive ends as failed: its monitor may be watching nothing.
 */
/** One URL per job: a monitor shared by two jobs stays green when one of them dies. */
export const HEARTBEAT_ENV = {
  sweep: "SWEEP_HEARTBEAT_URL",
  janitor: "JANITOR_HEARTBEAT_URL",
  tournament: "TOURNAMENT_HEARTBEAT_URL",
  pool: "POOL_HEARTBEAT_URL",
  reveal: "REVEAL_HEARTBEAT_URL",
  clock: "CLOCK_HEARTBEAT_URL",
} as const;
export const HEARTBEAT_EVERY_MS = 5 * 60_000;
const PING_TIMEOUT_MS = 10_000;

/**
 * True only for the monitor's exact "OK": healthchecks.io answers an address it does not know with status 200 and
 * "OK (not found)". Anything else is logged, never with the address, which is all it takes to ping as this keeper.
 */
export async function pingHeartbeat(url: string, outcome: "ok" | "fail", fetchFn: typeof fetch = fetch, timeoutMs = PING_TIMEOUT_MS, log: (m: string) => void = console.log): Promise<boolean> {
  const target = outcome === "ok" ? url : `${url.replace(/\/+$/, "")}/fail`;
  try {
    const res = await fetchFn(target, { signal: AbortSignal.timeout(timeoutMs) });
    const body = (await res.text()).trim();
    if (res.ok && body === "OK") return true;
    log(`heartbeat not delivered: ${res.ok && body === "OK (not found)" ? "the monitor does not know the address" : `status ${res.status}, not the monitor's OK`}`);
  } catch {
    log("heartbeat not delivered: no answer from the monitor");
  }
  return false;
}

export class Heartbeat {
  private lastOkAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly url: string | undefined,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  get enabled(): boolean {
    return this.url !== undefined;
  }

  /** Ping now (after a run). False when the ping did not arrive; true when it did, or no URL is set. */
  async ping(outcome: "ok" | "fail", now = Date.now()): Promise<boolean> {
    if (!this.url) return true;
    const sent = await pingHeartbeat(this.url, outcome, this.fetchFn);
    if (sent && outcome === "ok") this.lastOkAt = now;
    return sent;
  }

  /** Ping only if the last good ping is 5 minutes old: for a long-running loop between runs. */
  async pingIfDue(now = Date.now()): Promise<boolean> {
    if (!this.url || now - this.lastOkAt < HEARTBEAT_EVERY_MS) return false;
    return this.ping("ok", now);
  }
}

/** The heartbeat read from `envName`; with no URL it is off, and that is logged once here. */
export function heartbeatFrom(envName: string, env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch, log: (m: string) => void = console.log): Heartbeat {
  const url = env[envName]?.trim() || undefined;
  if (!url) log(`heartbeat off: ${envName} is not set`);
  return new Heartbeat(url, fetchFn);
}
