// Stories have no Quick play route: every Player has the default Games, read and ready.
import { QUICK_PLAY_DEFAULT } from "../../../../src/lib/quick-play-setting";
import type { QuickPlaySettingState } from "../../../../src/lib/quick-play-client";

export function useQuickPlaySetting(): QuickPlaySettingState {
  return { read: { status: "ready", setting: QUICK_PLAY_DEFAULT }, retry: () => {}, save: async () => {} };
}
