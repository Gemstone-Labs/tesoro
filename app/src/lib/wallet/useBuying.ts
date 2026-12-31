"use client";

import type { AccountView } from "@/lib/account";
import { useNowSecs } from "@/lib/chain/useNowSecs";
import { buyingFor, whilePaused, type Buying } from "./buying";
import { usePurchasesPaused } from "./usePurchasesPaused";

/** Whether the Player can buy Gemas now: the answer the Wallet, Buy Gemas and the Tournament page all show. */
export function useBuying(account: Pick<AccountView, "auth" | "wallet" | "readFailed">): Buying {
  return whilePaused(buyingFor(account, useNowSecs()), usePurchasesPaused());
}
