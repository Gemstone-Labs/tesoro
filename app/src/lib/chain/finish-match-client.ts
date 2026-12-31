import { PublicKey } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { seatKeys } from "@/lib/seat/seat-key";
import { getChain } from "./client";
import { closeMatchIx } from "./core/ix";
import type { GetToken } from "./demo-client";
import { finalizeAndFinish, finishMatch, type FinishDeps, type FinishResult, type Progress } from "./finish-match";
import { SponsorError, sponsorStatus, sponsoredSend } from "./sponsor-client";

/** A MatchState as the app's Anchor client decodes it, as far as finishing it needs. */
interface Read {
  inner: { stage: Partial<Record<"open" | "active" | "closed", object>> };
  payer: PublicKey;
}

const stageOf = (m: Read): Progress["stage"] => (m.inner.stage.closed ? "closed" : m.inner.stage.active ? "active" : "open");

/**
 * The steps that finish a Match, sent through the relayer so the Player's wallet pays nothing. On the paid-entry core the
 * Game's `finalize` settles the Match in one step; what is left is `close_match`, which returns the account's rent to its
 * payer, and which the server pays for while free transactions are paused too. Null when the wallet cannot sign one: the keeper's
 * janitor closes the account then, no Gemas wait on it.
 */
async function sponsoredDeps(signer: ChainSigner, getToken: GetToken): Promise<FinishDeps | null> {
  if (!signer.signSerialized) return null;
  const relayer = new PublicKey((await sponsorStatus()).relayer);
  const payers = new Map<string, PublicKey>();

  return {
    fetch: async (address) => {
      const m = (await getChain().core.account.matchState.fetchNullable(address)) as Read | null;
      if (!m) return null;
      payers.set(address.toBase58(), m.payer);
      return { stage: stageOf(m), phase: 0, line: 0 };
    },
    plan: async (progress, address) => {
      const payer = payers.get(address.toBase58());
      if (progress.stage !== "closed" || !payer) return { kind: "stalled", reason: "unread" };
      return { kind: "close", ix: closeMatchIx(relayer, address, payer) };
    },
    send: (step) => sponsoredSend(signer, getToken, [step.ix], { leaveUnclear: true }),
  };
}

const NOT_SENT: FinishResult = { done: false, stalled: "sponsor-unavailable", signatures: [] };

/** Runs a Game's `finalize`, then `close_match`, sponsored. Idempotent: any Player's page can call it, in any order. */
export async function finalizeAndFinishFree(signer: ChainSigner, getToken: GetToken, address: PublicKey, finalize: () => Promise<string | null | undefined>): Promise<FinishResult> {
  const deps = await sponsoredDeps(signer, getToken).catch(selfPayToNull);
  if (!deps) {
    await finalize();
    return NOT_SENT;
  }
  return closedFor(signer, await finalizeAndFinish(deps, address, finalize));
}

/** `close_match` for a Match whose `finalize` already landed (the page found it Closed). */
export async function finishMatchFree(signer: ChainSigner, getToken: GetToken, address: PublicKey): Promise<FinishResult> {
  const deps = await sponsoredDeps(signer, getToken).catch(selfPayToNull);
  return deps ? closedFor(signer, await finishMatch(deps, address)) : NOT_SENT;
}

/** The Match is closed: its seat key has nothing left to do and is deleted from this device. */
function closedFor(signer: ChainSigner, r: FinishResult): FinishResult {
  if (r.done && signer.seatMatchKey) void seatKeys().release(signer.seatMatchKey);
  return r;
}

/** Free transactions that cannot be used right now are not an error for finishing: the sweep does it. */
function selfPayToNull(e: unknown): null {
  if (e instanceof SponsorError && e.selfPay) return null;
  throw e;
}
