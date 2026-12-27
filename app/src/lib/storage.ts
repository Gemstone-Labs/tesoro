export type Store = Pick<Storage, "getItem" | "setItem">;

/** The browser's localStorage, or null on the server or when access throws (blocked site data). */
export function browserStore(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The browser would not keep or show what an entry needs remembered, so nothing was sent. Never read as "nothing is there". */
export class NotSavedError extends Error {
  constructor(options?: ErrorOptions) {
    super("Your browser could not save this entry, so it was not sent. Allow site data for this site, then try again.", options);
  }
}

/** Where there is no browser at all (a script, a test), what is kept lasts as long as the process. */
const inProcess = new Map<string, string>();
const orNotSaved = <T>(access: () => T): T => {
  try {
    return access();
  } catch (e) {
    throw new NotSavedError({ cause: e });
  }
};

/** `setItem` for what must be on the device before something is sent: throws `NotSavedError` when it is not. */
export const keepSafe = (key: string, text: string): void => orNotSaved(() => void (typeof localStorage === "undefined" ? inProcess.set(key, text) : localStorage.setItem(key, text)));
/** `getItem` that tells "nothing kept" (null) from "could not read" (throws `NotSavedError`). */
export const readSafe = <T>(key: string, parse: (text: string | null) => T): T => orNotSaved(() => parse(typeof localStorage === "undefined" ? (inProcess.get(key) ?? null) : localStorage.getItem(key)));
