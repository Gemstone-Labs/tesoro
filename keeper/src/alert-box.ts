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

/** Alerts of a job that starts afresh every run: each waits in a file until the app took it, and is then not repeated for a day. */
export interface AlertBox {
  /** Puts an alert in, before anything is posted. False when the same key already waits or was taken less than a day ago. */
  put(alert: BoxedAlert, now: number): boolean;
  /** Posts what waits, oldest first, for at most `budgetMs` in all. Returns how many the app did not take. */
  send(post: (alert: BoxedAlert, timeoutMs: number) => Promise<boolean>, now: number, budgetMs?: number): Promise<number>;
}

const DAY = 86_400;

export function fileAlertBox(path: string): AlertBox {
  const load = (): BoxState => {
    if (!existsSync(path)) return { waiting: [], taken: {} };
    try {
      return { waiting: [], taken: {}, ...JSON.parse(readFileSync(path, "utf8")) };
    } catch (e) {
      log("alerts", "-", `WARN the alert file ${path} is unreadable (${String((e as Error).message ?? e)}); starting it afresh`);
      return { waiting: [], taken: {} };
    }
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
      if (!state.waiting.length) return 0;
      const left = await deliver(state.waiting, post, budgetMs);
      const taken = Object.fromEntries(Object.entries(state.taken).filter(([, at]) => now - at < DAY));
      for (const a of state.waiting) if (!left.includes(a)) taken[a.key] = now;
      save({ waiting: left, taken });
      return left.length;
    },
  };
}
