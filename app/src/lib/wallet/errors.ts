import { plainError } from "@/lib/errors";

const FEE_MOVED = "The fee changed while you were looking. Check the new fee and try again.";

/** A failed Buy Gemas or Cash out as a Player reads it. */
export function walletError(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/fee is above the maximum|less than the minimum they signed/i.test(text)) return FEE_MOVED;
  if (/no (running )?tournament/i.test(text)) return "A new Tournament is starting. Try again in a moment.";
  return plainError(e);
}
