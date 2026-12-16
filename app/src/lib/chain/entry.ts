import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { type DemoError, ensureSol, type GetToken } from "./demo-client";
import { getChain } from "./client";
import { MIN_SOL_LAMPORTS } from "./config";
import { SponsorError, assignedSend, sponsorStatus, sponsoredSendBuilt, type SponsorHint } from "./sponsor-client";

let relayerCache: { key: PublicKey | null; at: number } | null = null;

/** The relayer's key, or null when free transactions are paused or unreachable. Cached for a minute. */
export async function relayerKey(): Promise<PublicKey | null> {
  if (relayerCache && Date.now() - relayerCache.at < 60_000) return relayerCache.key;
  let key: PublicKey | null = null;
  try {
    const s = await sponsorStatus();
    key = s.paused ? null : new PublicKey(s.relayer);
  } catch {
    key = null;
  }
  relayerCache = { key, at: Date.now() };
  return key;
}

/** Limits the relayer enforces per Account/day: the same instructions may be sent with the Player paying. */
const SELF_PAY_CODES = new Set(["account-limit", "pair-limit", "global-limit", "cost-limit", "too-many-failures", "too-many-cycles", "sponsor-paused", "sponsor-empty"]);
export const mayPayYourself = (e: unknown) => e instanceof SponsorError && (e.selfPay || SELF_PAY_CODES.has(e.code) || e.status === 429);

/**
 * Sends one transaction. `build(payer)` makes the instructions with `payer` in the slots the relayer may fill; with a
 * relayer the transaction is sponsored, else (or when the relayer refuses for a reason that is not the Player's) the Player
 * pays: wallet SOL is checked first. `sponsorable: false` skips the relayer (shapes its allow-list does not know).
 */
export async function sendEntryTx(
  signer: ChainSigner,
  getToken: GetToken,
  build: (payer: PublicKey, sponsored: boolean) => Promise<TransactionInstruction[]>,
  opts: { sponsorable?: boolean; assign?: boolean; /** Outside entry: the wallet vouches, not the login alone. */ entry?: boolean; /** Who signs and pays when the relayer cannot: the wallet (with the seat key). Defaults to `signer`. */ selfPay?: ChainSigner; /** What the sponsor needs beside the instructions. */ hint?: SponsorHint } = {},
): Promise<{ sig: string; sponsored: boolean; /** The join travelled without its table: ask for it once it confirms. */ table: boolean }> {
  const relayer = opts.sponsorable === false ? null : await relayerKey();
  if (relayer && signer.signSerialized) {
    try {
      const sent = await sponsoredSendBuilt(signer, getToken, await build(relayer, true), { entry: opts.entry !== false, hint: opts.hint });
      return { sig: sent.sig, sponsored: true, table: sent.table };
    } catch (e) {
      if (!mayPayYourself(e)) throw e;
    }
  }
  const payerSigner = opts.selfPay ?? signer;
  await ensureSol(payerSigner, getToken, MIN_SOL_LAMPORTS).catch((e: DemoError) => {
    if (e.code !== "error") throw e;
  });
  const own = await build(payerSigner.publicKey, false);
  // A join the Player pays for still arrives assigned when the server can; otherwise it travels alone and the keeper assigns.
  if (opts.assign) {
    try {
      return { sig: await assignedSend(payerSigner, getToken, own, (signed) => getChain().sendSignedRaw(signed)), sponsored: false, table: false };
    } catch (e) {
      if (!(e instanceof SponsorError)) throw e;
    }
  }
  return { sig: await getChain().sendBase(payerSigner, own), sponsored: false, table: !!opts.assign };
}

// ---- Match refs ------------------------------------------------------------------------------

/** A Match: the opener's Account and the opener's counter value. */
export interface MatchRef {
  opener: PublicKey;
  n: bigint;
}
