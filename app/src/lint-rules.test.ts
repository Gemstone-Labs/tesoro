import { ESLint } from "eslint";
import { expect, it } from "vitest";

/** The lint rules that keep new code on the shared send path and the shared time limit, tried on the mistakes they were written for. */
const lint = async (file: string, code: string) => {
  const [r] = await new ESLint({ overrideConfig: { linterOptions: { reportUnusedDisableDirectives: "off" } } }).lintText(code, { filePath: `src/${file}` });
  return r.messages.filter((m) => m.ruleId === "no-restricted-syntax").length;
};

it.each([
  ["a page that sends for itself", "lib/chain/new-flow.ts", "export const go = (c: any, raw: any) => c.base.sendRawTransaction(raw);"],
  ["a page that confirms for itself", "components/New.tsx", "export const go = (c: any, sig: string) => c.confirmTransaction(sig);"],
  ["a request without a limit", "lib/new-client.ts", 'export const get = () => fetch("/api/x");'],
  ["a request without a limit by default", "lib/new-client.ts", "export const get = (f: typeof fetch = fetch) => f;"],
  ["a connection without a limit", "server/new.ts", 'export const c = (Connection: any) => new Connection("https://rpc");'],
])("refuses %s", async (_what, file, code) => {
  expect(await lint(file, code)).toBe(1);
}, 60_000);

it("leaves the shared path itself alone", async () => {
  expect(await lint("games/block-puzzle/tx.ts", "export const go = (c: any, raw: any) => c.sendRawTransaction(raw);")).toBe(0);
  expect(await lint("lib/time-limit.ts", 'export const get = () => fetch("/api/x");')).toBe(0);
}, 60_000);
