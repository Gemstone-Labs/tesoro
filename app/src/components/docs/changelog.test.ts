import { describe, expect, it } from "vitest";
import { CHANGES } from "./changelog";

describe("What changed recently", () => {
  it("is newest first", () => {
    const dates = CHANGES.map((c) => c.iso);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("points at no button or rule that has gone", () => {
    for (const c of CHANGES) expect(`${c.title} ${c.body}`).not.toMatch(/rematch|5 seconds a move/i);
  });
});
