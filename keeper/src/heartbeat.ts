/**
 * Dead-keeper monitor. After each run the keeper pings a URL (healthchecks.io style); an external monitor mails the
 * founders when the pings stop. `/fail` is appended for a run that failed. A ping never throws and never stops a run. A wrong
 * address fails the run, because its monitor watches nothing until somebody corrects it; a monitor that is down does not.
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

export type Ping = "delivered" | "wrong address" | "no answer";

/**
 * Delivered is only the monitor's "OK". A wrong address is what somebody has to correct: not a web address, status 400 or 404, or
 * the "OK (not found)" healthchecks.io sends with status 200 for one it does not know. Everything else is an outage, status 200
 * included: "OK (rate limited)", or the page of a proxy on the way. What was not delivered is logged, never with the address,
 * which is all it takes to ping as this keeper.
 */
export async function pingHeartbeat(url: string, outcome: "ok" | "fail", fetchFn: typeof fetch = fetch, timeoutMs = PING_TIMEOUT_MS, log: (m: string) => void = console.log): Promise<Ping> {
  const target = outcome === "ok" ? url : `${url.replace(/\/+$/, "")}/fail`;
  const wrong = (): Ping => {
    log("heartbeat not delivered: the URL is not this monitor's address; correct it");
    return "wrong address";
  };
  if (!URL.canParse(target) || !/^https?:$/.test(new URL(target).protocol)) return wrong();
  try {
    const res = await fetchFn(target, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 400 || res.status === 404) return wrong();
    const answer = res.ok ? (await res.text()).trim() : "";
    if (answer === "OK") return "delivered";
    if (answer === "OK (not found)") return wrong();
    log(`heartbeat not delivered: the monitor answered with status ${res.status}${res.ok ? " and not its OK" : ""}`);
    return "no answer";
  } catch {
    log("heartbeat not delivered: no answer from the monitor");
    return "no answer";
  }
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

  private async send(url: string, outcome: "ok" | "fail", now: number): Promise<Ping> {
    const answer = await pingHeartbeat(url, outcome, this.fetchFn);
    if (answer === "delivered" && outcome === "ok") this.lastOkAt = now;
    return answer;
  }

  /** Ping now (after a run). False when the URL is a wrong address, which fails the run. */
  async ping(outcome: "ok" | "fail", now = Date.now()): Promise<boolean> {
    return !this.url || (await this.send(this.url, outcome, now)) !== "wrong address";
  }

  /** Ping only if the last good ping is 5 minutes old: for a long-running loop between runs. */
  async pingIfDue(now = Date.now()): Promise<boolean> {
    if (!this.url || now - this.lastOkAt < HEARTBEAT_EVERY_MS) return false;
    return (await this.send(this.url, "ok", now)) === "delivered";
  }
}

/** The heartbeat read from `envName`; with no URL it is off, and that is logged once here. */
export function heartbeatFrom(envName: string, env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch, log: (m: string) => void = console.log): Heartbeat {
  const url = env[envName]?.trim() || undefined;
  if (!url) log(`heartbeat off: ${envName} is not set`);
  return new Heartbeat(url, fetchFn);
}
