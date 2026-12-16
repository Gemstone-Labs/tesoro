import { describe, expect, it } from "vitest";
import { tournamentsToOpen } from "./tournament";

const HOUR = 3_600;
const WEEK = 7 * 24 * HOUR;
// Config: weekly Tournaments, one hour of seal grace. Tournament 7 runs [T7_END − WEEK, T7_END).
const config = { tournamentSecs: WEEK, sealGraceSecs: HOUR };
const T7_END = 1_800_000_000;
const t7 = { n: 7n, end: T7_END, sealGraceSecs: HOUR };

describe("tournamentsToOpen", () => {
  it("opens Tournament 1 when none was ever opened", () => {
    expect(tournamentsToOpen(null, config, 1_000, "sells")).toEqual([1n]);
  });
  it("opens nothing while the latest Tournament still sells", () => {
    expect(tournamentsToOpen(t7, config, T7_END - 1, "sells")).toEqual([]);
  });
  it("opens the next one the moment the latest ends, for a purchase", () => {
    expect(tournamentsToOpen(t7, config, T7_END, "sells")).toEqual([8n]);
  });
  it("lets a settle credit the ended Tournament during its seal grace", () => {
    expect(tournamentsToOpen(t7, config, T7_END + HOUR - 1, "takesTxp")).toEqual([]);
    expect(tournamentsToOpen(t7, config, T7_END + HOUR, "takesTxp")).toEqual([8n]);
  });
  it("opens every Tournament missed while nobody played, each starting where the last ended", () => {
    // Tournament 8 runs to T7_END + WEEK, 9 to + 2 WEEK: 2.5 weeks later, 8, 9 and 10 must open.
    expect(tournamentsToOpen(t7, config, T7_END + 2 * WEEK + WEEK / 2, "sells")).toEqual([8n, 9n, 10n]);
    // A settle at T7_END + WEEK + 30 min still lands in 8's seal grace.
    expect(tournamentsToOpen(t7, config, T7_END + WEEK + HOUR / 2, "takesTxp")).toEqual([8n]);
  });
});
