"use client";

import { useCallback, useState } from "react";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { AgeRequiredError } from "@/lib/age";
import { ageCall } from "@/lib/chain/age-client";
import type { GetToken } from "@/lib/chain/demo-client";
import { plainError } from "@/lib/errors";

/**
 * The 18+ question of a page that buys or enters. The page tries first; `asks(e)` opens the question when that was refused
 * because the Account's confirmation is not stored, so an Account that has one is never asked. `confirm` resolves true once
 * the answer is stored: the page then goes on with what the Player was doing.
 */
export function useAgeQuestion(signer: ChainSigner | null | undefined, getToken: GetToken) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const asks = useCallback((e: unknown): boolean => {
    if (!(e instanceof AgeRequiredError)) return false;
    setError(null);
    setOpen(true);
    return true;
  }, []);

  const confirm = async (): Promise<boolean> => {
    if (!signer) return false;
    setBusy(true);
    setError(null);
    try {
      await ageCall("confirm", signer, getToken);
      setOpen(false);
      return true;
    } catch (e) {
      setError(plainError(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { open, busy, error, asks, confirm, close: () => setOpen(false) };
}
