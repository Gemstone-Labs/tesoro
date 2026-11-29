import { describe, expect, it } from "vitest";
import { compact, fmtGemasUsd } from "./format";

describe("fmtGemasUsd", () => {
  it("shows whole dollars without cents", () => {
    expect(fmtGemasUsd(1900)).toBe("≈ $19");
    expect(fmtGemasUsd(100)).toBe("≈ $1");
  });
  it("keeps cents when the value has them", () => {
    expect(fmtGemasUsd(450)).toBe("≈ $4.50");
    expect(fmtGemasUsd(5)).toBe("≈ $0.05");
  });
  it("groups thousands and drops cents from $100", () => {
    expect(fmtGemasUsd(150000)).toBe("≈ $1,500");
    expect(fmtGemasUsd(12345)).toBe("≈ $123");
  });
  it("handles zero", () => {
    expect(fmtGemasUsd(0)).toBe("≈ $0");
  });
});

describe("compact", () => {
  it("keeps the top bar's short form: full below 10,000, one decimal above", () => {
    expect(compact(9_999)).toBe("9,999");
    expect(compact(12_650)).toBe("12.7K");
    expect(compact(126_500)).toBe("126.5K");
    expect(compact(1_265_000)).toBe("1.3M");
  });
  it("rounds down to whole thousands with wholeThousands, at most four characters", () => {
    expect(compact(9_999, true)).toBe("9,999");
    expect(compact(12_650, true)).toBe("12K");
    expect(compact(126_500, true)).toBe("126K");
    expect(compact(999_999, true)).toBe("999K");
  });
  it("rounds millions down to one decimal", () => {
    expect(compact(1_000_000, true)).toBe("1M");
    expect(compact(1_265_000, true)).toBe("1.2M");
    expect(compact(12_650_000, true)).toBe("12.6M");
  });
});
