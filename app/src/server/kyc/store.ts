import type { Rpc } from "../history/rpc";

export type KycStatus = "pending" | "verified" | "rejected";

/** Sessions and verified identities (migration 0032). Off chain only. */
export interface KycStore {
  putSession(session: string, wallet: string, provider: string): Promise<void>;
  /**
   * Records a provider's result at the provider's time `at` (ms; null when it gives none); an event older than the last
   * one applied to the session changes nothing. Returns the session's wallet, or null for an unknown session.
   */
  result(session: string, status: KycStatus, person: string | null, at: number | null): Promise<string | null>;
  session(session: string): Promise<{ wallet: string; status: string; verified: boolean } | null>;
  /**
   * The person verified for `wallet` and the provider that verified them, while the session that verified them stays
   * verified (the provider revoking it withdraws the identity until a fresh check passes).
   */
  identity(wallet: string): Promise<{ person: string; provider: string } | null>;
  /** The nullifier (hex) of a person for Tournament `n`: the one issued first, else `fresh`, which is then kept. */
  nullifier(provider: string, person: string, n: bigint, fresh: string): Promise<string>;
}

export const rpcKycStore = (rpc: Rpc): KycStore => ({
  async putSession(session, wallet, provider) {
    await rpc("kyc_session_put", { p_session: session, p_wallet: wallet, p_provider: provider });
  },
  result: async (session, status, person, at) => ((await rpc("kyc_session_result", { p_session: session, p_status: status, p_person: person, p_at: at })) as string | null) ?? null,
  session: async (session) => ((await rpc("kyc_session_of", { p_session: session })) as { wallet: string; status: string; verified: boolean } | null) ?? null,
  async identity(wallet) {
    const r = (await rpc("kyc_identity_of", { p_wallet: wallet })) as { person: string; provider: string } | null;
    return r ? { person: r.person, provider: r.provider } : null;
  },
  nullifier: async (provider, person, n, fresh) => (await rpc("kyc_nullifier", { p_provider: provider, p_person: person, p_n: n.toString(), p_nullifier: fresh })) as string,
});

/** In-process store for local dev without Supabase and for tests; same rules as the SQL. */
export class MemoryKycStore implements KycStore {
  private sessions = new Map<string, { wallet: string; provider: string; status: KycStatus; at: number | null }>();
  private identities = new Map<string, { person: string; provider: string; session: string }>();
  private nullifiers = new Map<string, string>();
  async putSession(session: string, wallet: string, provider: string) {
    if (!this.sessions.has(session)) this.sessions.set(session, { wallet, provider, status: "pending", at: null });
  }
  async result(session: string, status: KycStatus, person: string | null, at: number | null) {
    const s = this.sessions.get(session);
    if (!s) return null;
    if (status === "verified" && !person) throw new Error("a verified ID check needs the person");
    if (at !== null && s.at !== null && at < s.at) return s.wallet;
    s.status = status;
    s.at = at ?? s.at;
    if (status === "verified" && !this.standing(s.wallet)) this.identities.set(s.wallet, { person: person!, provider: s.provider, session });
    return s.wallet;
  }
  async session(session: string) {
    const s = this.sessions.get(session);
    return s ? { wallet: s.wallet, status: s.status, verified: !!this.standing(s.wallet) } : null;
  }
  async identity(wallet: string) {
    const i = this.standing(wallet);
    return i ? { person: i.person, provider: i.provider } : null;
  }
  async nullifier(provider: string, person: string, n: bigint, fresh: string) {
    const key = JSON.stringify([provider, person, n.toString()]);
    if (!this.nullifiers.has(key)) this.nullifiers.set(key, fresh);
    return this.nullifiers.get(key)!;
  }
  private standing(wallet: string) {
    const i = this.identities.get(wallet);
    return i && this.sessions.get(i.session)?.status === "verified" ? i : null;
  }
}
