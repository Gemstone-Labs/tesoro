import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { plainError, RETRY } from "../errors";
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

describe("program-specific refusals", () => {
  it("distinguishes Block Puzzle 6047 from core 6047, even with a log-less outer status", () => {
    const e = Object.assign(new Error('{"Custom":6047}'), {
      logs: ["Program 5WVV5k7ZrLP4LQ6mTpToLppF41cq2kasmW2bTnXVo7dj failed: custom program error: 0x179f"],
    });
    expect(errorNameOf(e)).toBe("NotUntabled");
    expect(entryError(e)).toMatch(/waiting for a table/);
    expect(entryError('{"Custom":6047}')).toMatch(/car/i);
  });
  it("uses the first failing program for nested calls and leaves unknown programs alone", () => {
    const outer = "Program AR9c426k5531GhYNSvQAz3YhpBvCc5x22YaKCesTAckh failed: custom program error: 6027";
    expect(entryError("Program ExpLHqvPEqbdEze5HaYWmnTsH9SXYa8jkXeuEvjRGzam failed: custom program error: 6027\n" + outer)).toMatch(/refund/);
    expect(errorNameOf("Program 11111111111111111111111111111111 failed: custom program error: 6027")).toBeNull();
  });
});

describe("deployed error messages", () => {
  const firstAdded = { block_puzzle: 6047, holdem: 6042, railcar: 6027, tesoro_core: 6047, trading_duel: 6034, vanguard: 6027 };
  for (const [program, first] of Object.entries(firstAdded)) {
    it(`decodes every new ${program} error in shared and entry screens`, () => {
      const idl = JSON.parse(readFileSync(new URL(`./idl/${program}.json`, import.meta.url), "utf8"));
      for (const { code, name } of idl.errors) {
        if (code < first) continue;
        const log = `Program ${idl.address} failed: custom program error: 0x${code.toString(16)}`;
        expect(errorNameOf(log)).toBe(name);
        expect(plainError(log)).not.toBe(RETRY);
        expect(entryError(log)).toBe(plainError(log));
      }
    });
  }
});
