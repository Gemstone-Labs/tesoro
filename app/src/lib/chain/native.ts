/**
 * What is left of the old-economy native module, kept only because files other workers own still import it
 * (`read.ts`: the two types; `entry.ts`, `games/railcar/*`: the helpers). Import from `./bytes` and `./core/pdas` instead;
 * delete this file when those imports move.
 */
import { pda, s } from "./bytes";
export { rdU64, u64 } from "./bytes";
export { accountPda, protectionsPda } from "./core/pdas";
import type { TreasuryRates } from "./fees";

/** The old simSOL Position and market views: nothing fills them on the paid-entry core. */
export type NativeInfo = Record<string, never>;
export interface NativeMarket {
  treasury: TreasuryRates | null;
}

/** The old shared simSOL custody; only `account.test`'s prize-line case still names it. */
export const nativeCustodyPda = () => pda([s("native")]);
