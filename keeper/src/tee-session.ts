import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * The keeper's rollup session, kept between runs in a file only the keeper's user can read (mode 600). A job started by a
 * timer is a new process each time; without this it logs in to the rollup on every start, and the rollup bans an address
 * that keeps logging in. The file holds login tokens: its contents are never logged, and a file other users could read
 * is not used; the next save replaces it with one they cannot.
 */
export interface SessionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function fileSessionStore(path: string, warn: (line: string) => void = () => {}): SessionStore {
  const load = (): Record<string, string> => {
    if (!existsSync(path)) return {};
    if (statSync(path).mode & 0o077) {
      warn(`the session file ${path} is readable by other users; it is not used`);
      return {};
    }
    try {
      const all = JSON.parse(readFileSync(path, "utf8"));
      return all && typeof all === "object" ? (all as Record<string, string>) : {};
    } catch {
      return {};
    }
  };
  const save = (all: Record<string, string>) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
    renameSync(tmp, path);
  };
  return {
    getItem: (key) => load()[key] ?? null,
    setItem(key, value) {
      save({ ...load(), [key]: value });
    },
    removeItem(key) {
      const all = load();
      if (!(key in all)) return;
      delete all[key];
      save(all);
    },
  };
}

/** The same session for a run that must write nothing (a dry run): it reuses a stored login and keeps no new one. */
export const readOnly = (store: SessionStore): SessionStore => ({ getItem: (key) => store.getItem(key), setItem: () => {}, removeItem: () => {} });
