import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { log } from "./act.ts";
import { ALERT_BUDGET_MS, deliver } from "./safety-sweep.ts";

export interface BoxedAlert {
  key: string;
  title: string;
  detail: string;
}

interface BoxState {
  waiting: BoxedAlert[];
  /** When the app took each alert, unix seconds; kept for a day. */
  taken: Record<string, number>;
}

/**
 * Alerts of a job that starts afresh every run: each waits in a file until the app took it, and is then not repeated for a day.
 * One process at a time may use the file (`requireUnit`). Both calls throw when the file cannot be written.
 */
export interface AlertBox {
  /** Puts an alert in, before anything is posted. False when the same key already waits or was taken less than a day ago. */
  put(alert: BoxedAlert, now: number): boolean;
  /**
   * Posts what waits, oldest first, for at most `budgetMs` in all. Returns how many the app did not take. Throws at the end when
   * this run found the file unreadable: what waited in it was not posted.
   */
  send(post: (alert: BoxedAlert, timeoutMs: number) => Promise<boolean>, now: number, budgetMs?: number): Promise<number>;
}

const DAY = 86_400;

const isState = (v: unknown): v is BoxState => {
  const { waiting, taken } = (v ?? {}) as Partial<BoxState>;
  return Array.isArray(waiting) && waiting.every((a) => typeof a?.key === "string" && typeof a.title === "string" && typeof a.detail === "string") && typeof taken === "object" && taken !== null && !Array.isArray(taken);
};

export function fileAlertBox(path: string): AlertBox {
  let setAside: string | null = null;
  const load = (): BoxState => {
    if (!existsSync(path)) return { waiting: [], taken: {} };
    const text = readFileSync(path, "utf8");
    try {
      const state: unknown = JSON.parse(text);
      if (isState(state)) return state;
    } catch {
      // not JSON: set aside below
    }
    const aside = `${path}.unreadable-${Date.now()}`;
    renameSync(path, aside);
    setAside = `the alert file was unreadable and is set aside as ${aside}: alerts waiting in it were not posted`;
    log("alerts", "-", `ERROR ${setAside}`);
    return { waiting: [], taken: {} };
  };
  const save = (state: BoxState) => {
    mkdirSync(dirname(path), { recursive: true });
    // Written whole beside the file, then moved into place: a save that dies while writing leaves the last good state.
    writeFileSync(`${path}.tmp`, JSON.stringify(state));
    renameSync(`${path}.tmp`, path);
  };
  return {
    put(alert, now) {
      const state = load();
      if (now - (state.taken[alert.key] ?? -DAY) < DAY) return false;
      const at = state.waiting.findIndex((a) => a.key === alert.key);
      if (at >= 0) state.waiting[at] = alert;
      else state.waiting.push(alert);
      save(state);
      return at < 0;
    },
    async send(post, now, budgetMs = ALERT_BUDGET_MS) {
      const state = load();
      let left: BoxedAlert[] = [];
      if (state.waiting.length) {
        // Before anything is posted: an alert whose delivery could not be recorded would go out again every run.
        save(state);
        left = await deliver(state.waiting, post, budgetMs);
        const taken = Object.fromEntries(Object.entries(state.taken).filter(([, at]) => now - at < DAY));
        for (const a of state.waiting) if (!left.includes(a)) taken[a.key] = now;
        save({ waiting: left, taken });
      }
      if (setAside) throw new Error(setAside);
      return left.length;
    },
  };
}

/**
 * Ends a job's run, failed (`error`) or not: posts what waits, then tells the monitor. Returns what the run failed on; an alert
 * that was not saved or not taken fails it too.
 */
export async function endRun(error: unknown, send: () => Promise<number>, heartbeat: { ping(outcome: "ok" | "fail"): Promise<unknown> }): Promise<unknown> {
  try {
    const left = await send();
    if (left) error ??= new Error(`${left} alert(s) did not reach the app; posted again on the next run`);
  } catch (e) {
    log("alerts", "-", `ERROR ${String((e as Error)?.message ?? e)}`);
    error ??= e;
  }
  await heartbeat.ping(error ? "fail" : "ok");
  return error;
}
