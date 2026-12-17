import type { QuickPlaySetting } from "@/lib/quick-play-setting";

/** Each Account's Quick play setting, off chain beside the Account's other per-Player records. */
export interface QuickPlayStore {
  /** What the Account saved, or null when it never saved one. */
  get(account: string): Promise<QuickPlaySetting | null>;
  put(account: string, setting: QuickPlaySetting, at: string): Promise<void>;
}

/** In memory, for tests and local work. */
export class MemoryQuickPlayStore implements QuickPlayStore {
  readonly rows = new Map<string, QuickPlaySetting>();
  async get(account: string) {
    return this.rows.get(account) ?? null;
  }
  async put(account: string, setting: QuickPlaySetting) {
    this.rows.set(account, setting);
  }
}
