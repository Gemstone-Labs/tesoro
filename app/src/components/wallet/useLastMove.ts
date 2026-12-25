import { useEffect, useRef } from "react";
import { NEVER_LANDED } from "@/lib/chain/sponsor-client";
import { CannotTellError, isUnsettled, settleLast, type PaidMove } from "@/lib/chain/last-sent";
import { walletError } from "@/lib/wallet/errors";

/** What a sheet shows of the wallet's last purchase or cash-out. `amount`: what it was for, base units. */
export type LastShown = { step: "earlier" | "form" } | { step: "done"; amount: bigint } | { step: "error"; error: string };

/**
 * A purchase or cash-out sent from an earlier sheet, another tab or before a reload, and still without an outcome, is shown until it
 * has one: when the sheet opens, and again when `check` is called before sending. It says whether there was one. When nobody can say,
 * each sheet shows the warning itself, and `warned` is the one it showed: the wallet pays for the next only with that.
 */
export function useLastMove(move: PaidMove, wallet: string | null, show: (last: LastShown) => void, refresh: () => Promise<unknown>) {
  const warned = useRef<string>(undefined);
  const check = async () => {
    if (!wallet || !isUnsettled(move, wallet, warned.current)) return false;
    show({ step: "earlier" });
    try {
      const { result, amount } = await settleLast(move, wallet, warned.current);
      if (result === "landed") show({ step: "done", amount });
      else if (result === "none") show({ step: "form" });
      else show({ step: "error", error: result === "expired" ? NEVER_LANDED : `Your last ${move} didn’t go through, so nothing was taken. Try again.` });
    } catch (e) {
      if (e instanceof CannotTellError) warned.current = e.note;
      show({ step: "error", error: walletError(e) });
    }
    await refresh();
    return true;
  };
  useEffect(() => {
    warned.current = undefined;
    void check();
    // once for each wallet the sheet opens with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move, wallet]);
  return { check, warned };
}
