import type { Rpc } from "../history/rpc";

/** Sessions and verified identities (migration 0032). Off chain only. */
export interface KycStore {
  putSession(session: string, wallet: string, provider: string): Promise<void>;
  /** Records a provider's result; returns the session's wallet, or null for an unknown session. */
  result(session: string, status: "pending" | "verified" | "rejected", person: string | null): Promise<string | null>;
  session(session: string): Promise<{ wallet: string; status: string; verified: boolean } | null>;
  /** The person verified for `wallet`, if any (the first one verified for it), and the provider that verified them. */
  identity(wallet: string): Promise<{ person: string; provider: string } | null>;
  /** The nullifier (hex) of a person for Tournament `n`: the one issued first, else `fresh`, which is then kept. */
  nullifier(provider: string, person: string, n: bigint, fresh: string): Promise<string>;
}

export const rpcKycStore = (rpc: Rpc): KycStore => ({
  async putSession(session, wallet, provider) {
    await rpc("kyc_session_put", { p_session: session, p_wallet: wallet, p_provider: provider });
  },
  result: async (session, status, person) => ((await rpc("kyc_session_result", { p_session: session, p_status: status, p_person: person })) as string | null) ?? null,
  session: async (session) => ((await rpc("kyc_session_of", { p_session: session })) as { wallet: string; status: string; verified: boolean } | null) ?? null,
  async identity(wallet) {
    const r = (await rpc("kyc_identity_of", { p_wallet: wallet })) as { person: string; provider: string } | null;
    return r ? { person: r.person, provider: r.provider } : null;
  },
  nullifier: async (provider, person, n, fresh) => (await rpc("kyc_nullifier", { p_provider: provider, p_person: person, p_n: n.toString(), p_nullifier: fresh })) as string,
});

/** In-process store for local dev without Supabase and for tests; same rules as the SQL. */
export class MemoryKycStore implements KycStore {
  private sessions = new Map<string, { wallet: string; provider: string; status: string }>();
  private identities = new Map<string, { person: string; provider: string }>();
  private nullifiers = new Map<string, string>();
  async putSession(session: string, wallet: string, provider: string) {
    if (!this.sessions.has(session)) this.sessions.set(session, { wallet, provider, status: "pending" });
  }
  async result(session: string, status: "pending" | "verified" | "rejected", person: string | null) {
    const s = this.sessions.get(session);
    if (!s) return null;
    if (status === "verified" && !person) throw new Error("a verified ID check needs the person");
    s.status = status;
    if (status === "verified" && !this.identities.has(s.wallet)) this.identities.set(s.wallet, { person: person!, provider: s.provider });
    return s.wallet;
  }
  async session(session: string) {
    const s = this.sessions.get(session);
    return s ? { wallet: s.wallet, status: s.status, verified: this.identities.has(s.wallet) } : null;
  }
  async identity(wallet: string) {
    return this.identities.get(wallet) ?? null;
  }
  async nullifier(provider: string, person: string, n: bigint, fresh: string) {
    const key = JSON.stringify([provider, person, n.toString()]);
    if (!this.nullifiers.has(key)) this.nullifiers.set(key, fresh);
    return this.nullifiers.get(key)!;
  }
}
