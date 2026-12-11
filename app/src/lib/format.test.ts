import { describe, expect, it } from "vitest";
import { fmtEntryUsd, fmtGemasUsd } from "./format";

// 1 Gema = 1 USDO = 1 USDC (paid-entry spec): a Gema amount is a dollar amount, not an estimate.
describe("fmtGemasUsd", () => {
  it("shows whole dollars without cents, and no approximation sign", () => {
    expect(fmtGemasUsd(19)).toBe("$19");
    expect(fmtGemasUsd(1)).toBe("$1");
  });
  it("keeps cents when the value has them", () => {
    expect(fmtGemasUsd(4.5)).toBe("$4.50");
  });
  it("groups thousands and drops cents from $100", () => {
    expect(fmtGemasUsd(1500)).toBe("$1,500");
    expect(fmtGemasUsd(123.45)).toBe("$123");
  });
  it("handles zero", () => {
    expect(fmtGemasUsd(0)).toBe("$0");
  });
});

describe("fmtEntryUsd", () => {
  it("names the ladder in dollars: $1, $5, $10", () => {
    expect([1, 5, 10].map(fmtEntryUsd)).toEqual(["$1", "$5", "$10"]);
  });
});
