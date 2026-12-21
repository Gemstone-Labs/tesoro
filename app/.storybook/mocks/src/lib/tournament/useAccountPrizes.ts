// Storybook: Ana's two $25 prizes of Tournament 6, as in the demo Tournament; a story's `parameters.data.prizes` replaces them.
import type { PrizeJson } from "../../../../../src/lib/tournament/notices";
import { storyData } from "../../../../../stories/support/data";

const small = (prize: number): PrizeJson => ({ n: 6, kind: "small-paid", prize, amount: "25000000", signature: "demo", blockTime: 1 });

export function useAccountPrizes(): { prizes: PrizeJson[] | null; error: boolean; retry: () => void } {
  const given = storyData().data.prizes;
  return { prizes: given === undefined ? [small(12), small(301)] : given === "error" ? null : given, error: given === "error", retry: () => {} };
}
