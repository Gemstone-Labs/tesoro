import { describe, expect, it } from "vitest";
import { QUICK_PLAY_DEFAULT, parseQuickPlaySetting, quickPlaySettingOf } from "./quick-play-setting";

describe("Quick play setting", () => {
  it("defaults to all four head-to-head Games and holds no entry", () => {
    expect(QUICK_PLAY_DEFAULT).toEqual({ games: ["vanguard", "holdem", "trading-duel", "block-puzzle"] });
    expect(quickPlaySettingOf(null)).toEqual(QUICK_PLAY_DEFAULT);
  });

  it("keeps a stored setting, Games in the fixed order", () => {
    expect(quickPlaySettingOf({ games: ["block-puzzle", "holdem"] })).toEqual({ games: ["holdem", "block-puzzle"] });
  });

  it("falls back to every Game when none of what was stored exists any more", () => {
    expect(quickPlaySettingOf({ games: ["railcar", "nope"] })).toEqual(QUICK_PLAY_DEFAULT);
  });

  it("accepts a saved setting only with at least one head-to-head Game, and nothing else", () => {
    expect(parseQuickPlaySetting({ games: ["vanguard", "holdem"] })).toEqual({ games: ["vanguard", "holdem"] });
    expect(parseQuickPlaySetting({ games: ["vanguard"], entry: 10 })).toEqual({ games: ["vanguard"] });
    expect(parseQuickPlaySetting({ games: [] })).toBeNull();
    expect(parseQuickPlaySetting({ games: ["railcar"] })).toBeNull();
    expect(parseQuickPlaySetting({ games: ["holdem", "railcar"] })).toBeNull();
    expect(parseQuickPlaySetting({ games: ["holdem", "holdem"] })).toEqual({ games: ["holdem"] });
    expect(parseQuickPlaySetting({ games: "holdem" })).toBeNull();
    expect(parseQuickPlaySetting(null)).toBeNull();
  });
});
