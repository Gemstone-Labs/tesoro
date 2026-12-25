import { ComputeBudgetProgram, TransactionMessage, VersionedTransaction, type Keypair, type PublicKey } from "@solana/web3.js";
import { refreshListingIx } from "@/lib/chain/core/ix";
import type { ChainReads } from "./service";

/** How long a refresh that failed is not tried again: a program core cannot hash fails the same way every time. */
const REFRESH_RETRY_MS = 60_000;

/**
 * Sends `refresh_listing` for a Game alone, paid by the relayer, and waits for it. Requests that arrive together share one
 * send. A failed dry run sends nothing and costs nothing.
 */
export function buildRecorder(relayer: Keypair, chain: Pick<ChainReads, "latestBlockhash" | "send">, now: () => number = Date.now) {
  const flying = new Map<string, Promise<void>>();
  const failedAt = new Map<string, number>();
  return (game: PublicKey): Promise<void> => {
    const id = game.toBase58();
    const running = flying.get(id);
    if (running) return running;
    if (now() - (failedAt.get(id) ?? -REFRESH_RETRY_MS) < REFRESH_RETRY_MS) return Promise.reject(new Error("refresh_listing failed a moment ago"));
    const sent = (async () => {
      const message = new TransactionMessage({
        payerKey: relayer.publicKey,
        recentBlockhash: (await chain.latestBlockhash()).blockhash,
        instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), refreshListingIx(game)],
      }).compileToV0Message();
      const tx = new VersionedTransaction(message);
      tx.sign([relayer]);
      await chain.send(tx.serialize());
    })();
    flying.set(id, sent);
    return sent.then(
      () => void flying.delete(id),
      (e) => {
        flying.delete(id);
        failedAt.set(id, now());
        throw e;
      },
    );
  };
}
