import type { ChainSigner } from "@/games/block-puzzle/chain";
import { AGE_REQUIRED, AGE_UNREAD, AGE_UNREAD_TEXT, AgeRequiredError } from "@/lib/age";
import { signAsWallet } from "@/lib/seat/wallet-only";
import { newNonce, signedMessage } from "./signed-request";
import { SponsorError } from "./sponsor-client";

/** Client side of the 18+ route (app/src/app/api/age/route.ts). */
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** `origin`: the app the route lives on, for a script outside the page. */
export async function ageCall(step: "status" | "confirm", signer: ChainSigner, getToken: () => Promise<string | null>, origin = ""): Promise<boolean> {
  const address = signer.publicKey.toBase58();
  const ts = Date.now();
  const nonce = newNonce();
  const signature = await signAsWallet(signer, signedMessage("tesoro-age", step, address, ts, nonce, {}));
  const token = await getToken().catch(() => null);
  const res = await fetch(origin + "/api/age", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ step, address, ts, nonce, signature: b64(signature) }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "That didn’t go through. Try again in a moment.");
  if (typeof json.confirmed !== "boolean") throw new Error("That didn’t go through. Try again in a moment.");
  if (json.confirmed) confirmed.add(address);
  return json.confirmed;
}

/** Accounts the server said are confirmed since this page loaded. A confirmation is never taken back, so it is asked once. */
const confirmed = new Set<string>();

/**
 * Before a purchase or an entry the Player pays for, which no server sees: goes on only when the server says the Account's
 * confirmation is stored. Throws `AgeRequiredError` when it is not, and says to try again when the server cannot tell.
 */
export async function requireStoredAge(signer: ChainSigner, getToken: () => Promise<string | null>): Promise<void> {
  if (confirmed.has(signer.publicKey.toBase58())) return;
  const stored = await ageCall("status", signer, getToken).catch((cause) => {
    throw new Error(AGE_UNREAD_TEXT, { cause });
  });
  if (!stored) throw new AgeRequiredError();
}

/** The sponsor refused for the 18+ confirmation: no other way to pay is tried. Any other error passes. */
export function stopForAge(e: unknown): void {
  if (!(e instanceof SponsorError)) return;
  if (e.code === AGE_REQUIRED) throw new AgeRequiredError();
  if (e.code === AGE_UNREAD) throw new Error(AGE_UNREAD_TEXT, { cause: e });
}
