import "../chain/polyfill";
import { PublicKey } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { signAsWallet } from "@/lib/seat/wallet-only";
import { getChain } from "../chain/client";
import { tournamentPda, usdoMintPda } from "../chain/core/pdas";
import { bigFlag, decodeTournamentState } from "../chain/core/tournament-state";
import { claimBigIxs } from "../chain/core/tournament-ix";
import { ensureSol, type GetToken } from "../chain/demo-client";
import { newNonce, signedMessage, type SignedFields } from "../chain/signed-request";
import { compileTx } from "../chain/tx-fit";
import { fetchInTime } from "../time-limit";

/** Client side of the ID check and the big-prize claim (server/kyc/routes.ts). */

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const bytesOf = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Rent of the claim record and, when missing, of the wallet's USDO account, plus fees. */
const CLAIM_LAMPORTS = 5_000_000;
const CLAIM_UNITS = 200_000;

async function post<T>(path: string, body: unknown, token: string | null = null): Promise<T> {
  const res = await fetchInTime(path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error ?? "That didn’t go through. Try again in a moment."), { code: json.code as string | undefined });
  return json as T;
}

async function signed<T>(path: string, step: "start" | "prepare", signer: ChainSigner, getToken: GetToken, fields: SignedFields = {}): Promise<T> {
  const address = signer.publicKey.toBase58();
  const ts = Date.now();
  const nonce = newNonce();
  const signature = await signAsWallet(signer, signedMessage("tesoro-kyc", step, address, ts, nonce, fields));
  return post<T>(path, { step, address, ts, nonce, signature: b64(signature), ...fields }, await getToken().catch(() => null));
}

const sessionKey = (wallet: string) => `tesoro-kyc-session:${wallet}`;

/** Starts the ID check and sends the Player to the provider; the session id waits in this browser for their return. */
export async function startIdCheck(signer: ChainSigner, getToken: GetToken): Promise<void> {
  const { url, session } = await signed<{ url: string; session: string }>("/api/kyc/start", "start", signer, getToken);
  localStorage.setItem(sessionKey(signer.publicKey.toBase58()), session);
  window.location.assign(url);
}

export type IdCheckStatus = "none" | "pending" | "verified" | "rejected";

/** Where this wallet's last ID check from this browser stands. */
export async function idCheckStatus(wallet: string): Promise<IdCheckStatus> {
  const session = localStorage.getItem(sessionKey(wallet));
  if (!session) return "none";
  const res = await fetchInTime(`/api/kyc/session?session=${encodeURIComponent(session)}`, { cache: "no-store" });
  if (res.status === 404) return "none";
  const json = (await res.json().catch(() => ({}))) as { status?: string; verified?: boolean };
  if (json.verified) return "verified";
  return json.status === "rejected" ? "rejected" : "pending";
}

/** Whether the chain has paid big prize `prize` of Tournament `n`. Only the winner's own wallet can take it, so for them that means claimed. */
async function isPaid(n: bigint, prize: number): Promise<boolean> {
  const address = tournamentPda(n);
  const info = await getChain().base.getAccountInfo(address, "confirmed");
  return info !== null && bigFlag(decodeTournamentState(address, info.data).bigPaid, prize);
}

/**
 * Claims big prize `prize` (0 grand, 1.. big) of Tournament `n`: the server gives this person's nullifier, the wallet pays
 * the claim's rent, the server's ID-check key co-signs, the wallet signs last and sends. Resolves with the signature, or null when
 * an earlier claim of theirs had already gone through (its reply was lost).
 */
export async function claimBigPrize(signer: ChainSigner, getToken: GetToken, n: bigint, prize: number): Promise<string | null> {
  if (!signer.signSerialized) throw new Error("This wallet can't sign the claim. Sign in with the wallet that won.");
  const paid = () => isPaid(n, prize).catch(() => false);
  if (await paid()) return null;
  const prep = await signed<{ nullifier: string; expiry: number; kyc: string }>("/api/tournament/claim/prepare", "prepare", signer, getToken, { id: n.toString() });
  await ensureSol(signer, getToken, CLAIM_LAMPORTS);
  const wallet = signer.publicKey;
  const nullifier = Uint8Array.from(prep.nullifier.match(/../g)!.map((h) => parseInt(h, 16)));
  const ixs = claimBigIxs({ n, prize, wallet, kyc: new PublicKey(prep.kyc), payer: wallet, nullifier, expiry: prep.expiry, usdoMint: usdoMintPda() });
  const { blockhash, lastValidBlockHeight } = await getChain().base.getLatestBlockhash("confirmed");
  const unsigned = compileTx(wallet, blockhash, ixs, { units: CLAIM_UNITS });
  const { tx } = await post<{ tx: string }>("/api/tournament/claim/cosign", { tx: b64(unsigned.serialize()) });
  try {
    return await getChain().sendSignedRaw(await signer.signSerialized(bytesOf(tx)), lastValidBlockHeight);
  } catch (e) {
    if (await paid()) return null;
    throw e;
  }
}
