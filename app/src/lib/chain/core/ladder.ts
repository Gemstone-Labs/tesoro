/** The entry ladder of tesoro_core (`ledger::ENTRY_SIZES`): $1, $5 and $10, in base units (1 Gema = 1,000,000). */
export const ENTRY_SIZES: readonly bigint[] = [1_000_000n, 5_000_000n, 10_000_000n];

export const isLadderEntry = (entry: bigint): boolean => ENTRY_SIZES.includes(entry);
