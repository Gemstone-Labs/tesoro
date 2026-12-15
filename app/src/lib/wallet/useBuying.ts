"use client";

import type { AccountView } from "@/lib/account";
import { useNowSecs } from "@/lib/chain/useNowSecs";
import { buyingOf, walletRead, type Buying } from "./buying";

/** Whether the signed-in Player can buy Gemas now: the answer the Wallet and the Buy Gemas sheet both show. */
export function useBuying({ wallet, readFailed }: Pick<AccountView, "wallet" | "readFailed">): Buying {
  const now = useNowSecs();
  return buyingOf(walletRead(wallet), { failed: readFailed, now });
}
