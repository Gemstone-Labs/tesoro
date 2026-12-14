import type { Passport } from "@/server/history/reads";

/** The Passport of an Account from its route; null when the history is not available. */
export async function fetchPassport(account: string, fetcher: typeof fetch = (...a) => fetch(...a)): Promise<Passport | null> {
  try {
    const res = await fetcher(`/api/passport/${account}`);
    return res.ok ? ((await res.json()) as Passport) : null;
  } catch {
    return null;
  }
}
