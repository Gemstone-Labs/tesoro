import { decodeJwt } from "jose";

const REFRESH_BEFORE_EXPIRY_MS = 30_000;

const lastsUntil = (token: string): number => {
  try {
    const { exp } = decodeJwt(token);
    return typeof exp === "number" ? exp * 1000 : 0;
  } catch {
    return 0;
  }
};

/**
 * The Privy identity token for the sponsor's login-only entry. Privy's `getIdentityToken()` refetches the user over HTTP
 * and deletes the held token whenever that reply carries none, so calling it on every entry step lost the token mid-entry
 * and sent the wallet to sign. Show the token Privy already holds (its session refresh renews it) and look it up only when
 * none is held or it is within 30 s of expiry. The sponsor verifies the token, subject and wallet on every request.
 */
export function freshIdentity(held: () => string | null, lookUp: () => Promise<string | null>): () => Promise<string | null> {
  let pending: Promise<string | null> | undefined;
  return () => {
    const token = held();
    if (token && lastsUntil(token) - REFRESH_BEFORE_EXPIRY_MS > Date.now()) return Promise.resolve(token);
    pending ??= lookUp().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
