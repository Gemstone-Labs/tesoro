import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CORE, TESORO, entryError, errorNameOf } from "./entry-errors";

describe("entryError", () => {
  it("reads the error name from the program log", () => {
    expect(entryError(new Error("base tx failed abc\nProgram log: AnchorError ... Error Code: OnBreak. Error Number: 9002."))).toMatch(/Break/);
    expect(entryError(new Error("Program log: AnchorError ... Error Code: NotEnoughGemas. Error Number: 6017."))).toMatch(/enough Gemas/);
  });
  it("reads TesoroError numbers from 6000 and CoreError numbers from 9000", () => {
    expect(entryError(new Error(`failed {"InstructionError":[0,{"Custom":${6000 + TESORO.indexOf("NotEnoughGemas")}}]}`))).toMatch(/enough Gemas/);
    expect(entryError(new Error(`custom program error: 0x${(9000 + CORE.indexOf("EntryLimitReached")).toString(16)}`))).toMatch(/Entry Limit/);
    expect(entryError(new Error(`{"Custom":${6000 + TESORO.indexOf("TermsMismatch")}}`))).toMatch(/changed/);
    expect(entryError(new Error(`{"Custom":${9000 + CORE.indexOf("FeeAboveMax")}}`))).toMatch(/fee/i);
  });
  it("falls back to the shared sentence for anything else", () => {
    expect(entryError(new Error("blockhash not found"))).toMatch(/busy/);
  });
});

describe("error tables", () => {
  // tesoro_core numbers its errors by position, so a name added, removed or renamed in Rust shifts every code after it.
  const rust = (file: string) => readFileSync(fileURLToPath(new URL(`../../../../programs/tesoro_core/src/${file}`, import.meta.url)), "utf8");
  const variants = (src: string, start: string) => {
    const body = src.slice(src.indexOf(start) + start.length);
    return [...body.slice(0, body.indexOf("\n}")).matchAll(/^\s{4}(\w+)(?: =>|,)/gm)].map((m) => m[1]);
  };
  it("match the program's TesoroError and CoreError, in order", () => {
    expect(TESORO).toEqual(variants(rust("error.rs"), "pub enum TesoroError {"));
    expect(CORE).toEqual(variants(rust("ledger/mod.rs"), "core_errors! {"));
  });
});

describe("errorNameOf", () => {
  it("names the program's error, so a screen can offer Buy Gemas when the Player is short", () => {
    expect(errorNameOf(new Error(`{"Custom":${6000 + TESORO.indexOf("NotEnoughGemas")}}`))).toBe("NotEnoughGemas");
    expect(errorNameOf(new Error("blockhash not found"))).toBeNull();
  });
});
