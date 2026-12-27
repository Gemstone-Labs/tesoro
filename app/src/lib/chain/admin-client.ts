import type { ChainSigner } from "@/games/block-puzzle/chain";
import { signAsWallet } from "@/lib/seat/wallet-only";
import type { ReviewReply } from "@/lib/review/flags";
import { newNonce, signedMessage } from "./signed-request";
import { fetchInTime } from "@/lib/time-limit";

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** Client side of /api/admin/review: signs the request with the admin's wallet. */
export async function fetchReview(signer: ChainSigner, getToken: () => Promise<string | null>): Promise<ReviewReply> {
  const address = signer.publicKey.toBase58();
  const ts = Date.now();
  const nonce = newNonce();
  const signature = await signAsWallet(signer, signedMessage("tesoro-admin", "review", address, ts, nonce, {}));
  const token = await getToken().catch(() => null);
  const res = await fetchInTime("/api/admin/review", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ step: "review", address, ts, nonce, signature: b64(signature) }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 403 ? "This wallet is not on the review list." : (json.error ?? "That didn’t go through. Try again in a moment."));
  return json as ReviewReply;
}

/** Client side of /api/admin/listing: one signed call (list, accept or reject, record a payment). */
export async function callListing(
  signer: ChainSigner,
  getToken: () => Promise<string | null>,
  step: "studios" | "studio-decide" | "studio-pay",
  fields: Partial<Record<"id" | "intent" | "code" | "version" | "months" | "position", string | number>> = {},
): Promise<import("@/server/listing/service").AdminReply> {
  const address = signer.publicKey.toBase58();
  const ts = Date.now();
  const nonce = newNonce();
  const signature = await signAsWallet(signer, signedMessage("tesoro-admin", step, address, ts, nonce, fields));
  const token = await getToken().catch(() => null);
  const res = await fetchInTime("/api/admin/listing", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ step, address, ts, nonce, signature: b64(signature), ...fields }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 403 ? "This wallet is not on the admin list." : (json.error ?? "That didn’t go through. Try again in a moment."));
  return json;
}
