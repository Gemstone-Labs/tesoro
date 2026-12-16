"use client";

import { useEffect, useRef, useState } from "react";
import { BuyGemasSheet } from "@/components/wallet/BuyGemasSheet";
import { useAuth } from "@/lib/auth/context";
import { onDeposit, type DepositIntent } from "@/lib/deposit/bus";

/** Mounted once in the app shell: opens the Buy Gemas sheet on `requestDeposit`, signing in first when needed. */
export function DepositHost() {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const [intent, setIntent] = useState<DepositIntent | null>(null);
  // One subscription for the shell's lifetime: re-subscribing when `auth` changes would drop a request made in that same commit.
  const gate = useRef(auth.gate);
  useEffect(() => {
    gate.current = auth.gate;
  }, [auth.gate]);
  useEffect(
    () =>
      onDeposit((next) =>
        gate.current("deposit", () => {
          setIntent(next);
          setOpen(true);
        }),
      ),
    [],
  );
  return <BuyGemasSheet open={open} onClose={() => setOpen(false)} intent={intent} />;
}
