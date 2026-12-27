import type { ChainSigner } from "@/games/block-puzzle/chain";
import { AGE_REQUIRED, AGE_UNREAD, AGE_UNREAD_TEXT, AgeRequiredError } from "@/lib/age";
import { signAsWallet } from "@/lib/seat/wallet-only";
import { newNonce, signedMessage } from "./signed-request";
import { SponsorError } from "./sponsor-client";
import { fetchInTime } from "../time-limit";

/** Client side of the 18+ route (app/src/app/api/age/route.ts). */
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** The check got no answer: the app's server was not reached, or could not read or keep the record. */
class AgeUnanswered extends Error {}
const NOT_THROUGH = "That didn’t go through. Try again in a moment.";
/** A request is refused when its time is over five minutes from the server's. */
const LATE = "That request reached us too late. Check that the clock on your device is right, then try again.";

/** `origin`: the app the route lives on, for a script outside the page. */
export async function ageCall(step: "status" | "confirm", signer: ChainSigner, getToken: () => Promise<string | null>, origin = ""): Promise<boolean> {
  const address = signer.publicKey.toBase58();
  const ts = Date.now();
  const nonce = newNonce();
  const signature = await signAsWallet(signer, signedMessage("tesoro-age", step, address, ts, nonce, {}));
  const token = await getToken().catch(() => null);
  const res = await fetchInTime(origin + "/api/age", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ step, address, ts, nonce, signature: b64(signature) }),
  }).catch((cause: unknown) => {
    throw new AgeUnanswered(cause instanceof Error ? cause.message : NOT_THROUGH, { cause });
  });
  const json = await res.json().catch(() => ({}));
  if (res.status >= 400 && res.status < 500 && typeof json.error === "string") throw new Error(json.code === "stale" ? LATE : json.error);
  if (!res.ok || typeof json.confirmed !== "boolean") throw new AgeUnanswered(json.error ?? NOT_THROUGH);
  if (json.confirmed) confirmed.add(address);
  return json.confirmed;
}

/** Accounts the server said are confirmed since this page loaded. A confirmation is never taken back, so it is asked once. */
const confirmed = new Set<string>();

/**
 * Before a purchase or an entry the Player pays for, which no server sees: goes on only when the server says the Account's
 * confirmation is stored. Throws `AgeRequiredError` when it is not, says to try again when the server cannot tell, and passes on
 * why the request itself failed (the wallet declined to sign, the server refused it).
 */
export async function requireStoredAge(signer: ChainSigner, getToken: () => Promise<string | null>): Promise<void> {
  if (confirmed.has(signer.publicKey.toBase58())) return;
  const stored = await ageCall("status", signer, getToken).catch((cause: unknown) => {
    throw cause instanceof AgeUnanswered ? new Error(AGE_UNREAD_TEXT, { cause }) : cause;
  });
  if (!stored) throw new AgeRequiredError();
}

/** The sponsor built an entry for this wallet, which it does only for an Account whose confirmation is stored. */
export const ageIsStored = (signer: ChainSigner): void => void confirmed.add(signer.publicKey.toBase58());

/** The sponsor refused for the 18+ confirmation: no other way to pay is tried. Any other error passes. */
export function stopForAge(e: unknown): void {
  if (!(e instanceof SponsorError)) return;
  if (e.code === AGE_REQUIRED) throw new AgeRequiredError();
  if (e.code === AGE_UNREAD) throw new Error(AGE_UNREAD_TEXT, { cause: e });
}
