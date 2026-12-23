import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CURRENT_SIZE } from "./account-sizes";

const rust = (path: string) => readFileSync(fileURLToPath(new URL(`../../../../programs/tesoro_core/src/${path}`, import.meta.url)), "utf8");
/** The sum a `pub const SPACE: usize = a + b + ...;` line spells, with named terms looked up in `terms`. */
const sumOf = (expr: string, terms: Record<string, number>) =>
  expr.split("+").reduce((n, t) => {
    const term = t.trim();
    const product = /^(\d+) \* (\d+)$/.exec(term);
    return n + (product ? Number(product[1]) * Number(product[2]) : /^\d+$/.test(term) ? Number(term) : terms[term]);
  }, 0);

describe("CURRENT_SIZE", () => {
  // A wrong MatchState length makes every Match list come back empty (or full of undecodable old records).
  it("matchState is the program's MatchState::SPACE", () => {
    const record = /impl MatchRecord \{[^}]*?pub const SPACE: usize = ([^;]+);/s.exec(rust("ledger/lifecycle.rs"))![1];
    const state = /impl MatchState \{[^}]*?pub const SPACE: usize = ([^;]+);/s.exec(rust("state.rs"))![1];
    expect(state.replace(/\s+/g, " ")).toBe("DISC + 1 + 2 + MatchRecord::SPACE + 4 + 32 + 33");
    expect(CURRENT_SIZE.matchState).toBe(sumOf(state, { DISC: 8, "MatchRecord::SPACE": sumOf(record, {}) }));
  });
});
