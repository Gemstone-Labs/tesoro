"use client";

import type { Connection, PublicKey } from "@solana/web3.js";
import { useEffect, useMemo } from "react";
import { ChainClock, readClockAccount, wakeOnReturn } from "./chain-clock";

/** The rollup's clock for a Match page, read through the Game's own rollup connection. `game` and `program` must be stable. */
export function useChainClock<S>(signer: S | null, game: () => { teeConnection(signer: S): Promise<Connection> }, program: PublicKey): ChainClock {
  const clock = useMemo(
    () =>
      new ChainClock(async () => {
        if (!signer) throw new Error("Not signed in");
        return readClockAccount(await game().teeConnection(signer));
      }, program.toBase58()),
    [signer, game, program],
  );
  useEffect(() => wakeOnReturn(clock), [clock]);
  return clock;
}
