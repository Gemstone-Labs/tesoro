import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { SponsorError, SponsorSentError, sentOutcome, type SentCopy } from "@/lib/chain/sponsor-client";

/**
 * Sponsored step-offs that got no clear answer, by car and wallet. The chain takes one step-off of a seat and pays one refund.
 * Kept by the page
 * only, as a copy can land for about a minute.
 */
const unclear = new Map<string, { copy: SentCopy; at: number }[]>();
const keyOf = (car: string, wallet: PublicKey) => `${car}:${wallet.toBase58()}`;
/** Past this no copy can land, whether or not the server can say so. */
const COPY_LIFE_MS = 5 * 60_000;
const ASK_MS = 10_000;

/** Before `wallet` boards `car`: resolves once no step-off of theirs from it can still land, and throws what to tell the Player while one may. */
export async function stepOffSettled(car: string, wallet: PublicKey): Promise<void> {
  const key = keyOf(car, wallet);
  const live = (unclear.get(key) ?? []).filter((c) => Date.now() - c.at < COPY_LIFE_MS);
  const outcomes = await Promise.all(live.map((c) => sentOutcome(c.copy, ASK_MS)));
  const left = live.filter((_, i) => outcomes[i].outcome === "unknown");
  if (!left.length) return void unclear.delete(key);
  unclear.set(key, left);
  throw new Error("Your step-off from this car is still finishing. Board again in a minute.");
}

/**
 * The page's step-off. The seat key the seat names signs it and the relayer pays: no wallet signature (seat-keys user story
 * 9; core takes the key through `acts_for`). Without that key on this device, or when the sponsor refuses it, the wallet
 * steps off as before: through the sponsor, else paying itself. The wallet also steps off when the sponsor's copy may still be
 * on its way: the car can leave meanwhile, and the chain takes only one step-off of a seat. That copy is settled before the
 * Player boards this car again (`stepOffSettled`).
 */
export async function sendStepOff(d: {
  /** The car's Match address. */
  car: string;
  wallet: ChainSigner;
  seat: ChainSigner | null;
  /** The key the Player's seat names (`SeatView.signer`). */
  seatSigner: PublicKey;
  build(caller: PublicKey): Promise<TransactionInstruction>;
  sponsored(signer: ChainSigner, ixs: TransactionInstruction[]): Promise<string>;
  selfPaid(signer: ChainSigner, ixs: TransactionInstruction[]): Promise<string>;
}): Promise<string> {
  const copies: SentCopy[] = [];
  const note = (e: unknown) => {
    const key = keyOf(d.car, d.wallet.publicKey);
    if (!(e instanceof SponsorSentError)) return;
    copies.push(e.sent);
    unclear.set(key, [...(unclear.get(key) ?? []), { copy: e.sent, at: Date.now() }]);
  };
  if (d.seat && d.seatSigner.equals(d.seat.publicKey)) {
    try {
      return await d.sponsored(d.seat, [await d.build(d.seat.publicKey)]);
    } catch (e) {
      if (!(e instanceof SponsorError || e instanceof SponsorSentError)) throw e;
      note(e);
    }
  }
  const ix = await d.build(d.wallet.publicKey);
  return d.sponsored(d.wallet, [ix]).catch((e: unknown) => {
    note(e);
    return d.selfPaid(d.wallet, [ix]).catch(async (refused: unknown) => {
      // The chain takes one step-off of a seat: refused because one of the copies before it landed, the Player is off.
      const landed = (await Promise.all(copies.map((c) => sentOutcome(c, ASK_MS)))).find((o) => o.outcome === "landed");
      if (!landed?.signature) throw refused;
      return landed.signature;
    });
  });
}
