/**
 * The message a wallet signs for a server route call (/api/demo-advance and the admin routes). It covers
 * the step, the wallet, the time, a single-use nonce and every other request field, so a captured
 * request can be neither replayed nor sent with different fields. The server rebuilds it from the body.
 */
export const SIGNED_FIELDS = ["id", "months", "position", "email", "enabled", "code", "intent", "version", "match"] as const;
export type SignedFields = Partial<Record<(typeof SIGNED_FIELDS)[number], string | number>>;
export type SignedScope = "tesoro-demo" | "tesoro-admin" | "tesoro-invite" | "tesoro-age" | "tesoro-sponsor" | "tesoro-friends" | "tesoro-presence" | "tesoro-kyc" | "tesoro-quick-play";

/**
 * `seatKey` is set when a Seat key signs for the wallet `address`: the message then names the key, so a wallet
 * signature can never pass as a seat-key one (or the reverse) and the key is bound to the Account it acts for.
 */
// Preserve the three vacant slots in the signed payload for installed clients.
const wireFields = [null, null, "id", "months", "position", null, ...SIGNED_FIELDS.slice(3)] as const;
export const signedMessage = (scope: SignedScope, step: string, address: string, ts: number, nonce: string, fields: SignedFields, seatKey?: string) =>
  `${scope}|${step}|${address}|${ts}|${nonce}|${JSON.stringify(wireFields.map((k) => k === null ? null : fields[k] ?? null))}${seatKey ? `|seat:${seatKey}` : ""}`;

/** 16 random bytes, hex. */
export function newNonce(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
