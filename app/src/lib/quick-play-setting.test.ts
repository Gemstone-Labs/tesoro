import { describe, expect, it } from "vitest";
import { QUICK_PLAY_DEFAULT, parseQuickPlaySetting, quickPlaySettingOf } from "./quick-play-setting";

describe("Quick play setting", () => {
  it("defaults to all four head-to-head Games and the smallest entry", () => {
    expect(QUICK_PLAY_DEFAULT).toEqual({ games: ["vanguard", "holdem", "trading-duel", "block-puzzle"], entry: 1 });
    expect(quickPlaySettingOf(null)).toEqual(QUICK_PLAY_DEFAULT);
  });

  it("keeps a stored setting, Games in the fixed order", () => {
    expect(quickPlaySettingOf({ games: ["block-puzzle", "holdem"], entry: 5 })).toEqual({ games: ["holdem", "block-puzzle"], entry: 5 });
  });

  it("falls back per part when what was stored no longer exists", () => {
    expect(quickPlaySettingOf({ games: ["railcar", "nope"], entry: 5 })).toEqual({ games: QUICK_PLAY_DEFAULT.games, entry: 5 });
    expect(quickPlaySettingOf({ games: ["holdem"], entry: 7 })).toEqual({ games: ["holdem"], entry: 1 });
  });

  it("accepts a saved setting only with at least one head-to-head Game and an entry on the ladder", () => {
    expect(parseQuickPlaySetting({ games: ["vanguard", "holdem"], entry: 10 })).toEqual({ games: ["vanguard", "holdem"], entry: 10 });
    expect(parseQuickPlaySetting({ games: [], entry: 1 })).toBeNull();
    expect(parseQuickPlaySetting({ games: ["railcar"], entry: 1 })).toBeNull();
    expect(parseQuickPlaySetting({ games: ["holdem", "railcar"], entry: 1 })).toBeNull();
    expect(parseQuickPlaySetting({ games: ["holdem", "holdem"], entry: 1 })).toEqual({ games: ["holdem"], entry: 1 });
    expect(parseQuickPlaySetting({ games: ["holdem"], entry: 3 })).toBeNull();
    expect(parseQuickPlaySetting({ games: "holdem", entry: 1 })).toBeNull();
    expect(parseQuickPlaySetting(null)).toBeNull();
  });
});
