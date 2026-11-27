import { decodeJwt } from "jose";

/** Privy's getter refreshes the identity over HTTP. Share a fresh result across a burst of entry steps for this login. */
export function sessionIdentity(get: () => Promise<string | null>): () => Promise<string | null> {
  let token: string | null = null;
  let reuseUntil = 0;
  let pending: Promise<string | null> | undefined;

  async function refresh() {
    token = await get();
    reuseUntil = 0;
    if (token) {
      try {
        // Expiry only bounds reuse. The sponsor verifies the token, subject and wallet for every request.
        const { exp } = decodeJwt(token);
        if (typeof exp === "number") reuseUntil = Math.min(Date.now() + 60_000, exp * 1000 - 30_000);
      } catch {
        // Forward the SDK result once. Only tokens with a readable expiry can be reused.
      }
    }
    return token;
  }

  return () => {
    if (Date.now() < reuseUntil) return Promise.resolve(token);
    pending ??= refresh().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
