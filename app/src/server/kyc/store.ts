import type { Rpc } from "../history/rpc";
import type { KycStatus } from "./provider";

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
   * The wallet's identity with `provider`: the person of its check by that provider that has stood verified longest. A
   * revoked check names nobody; the wallet's next standing check, or a fresh one, takes over.
   */
  identity(wallet: string, provider: string): Promise<string | null>;
  /** The nullifier (hex) of a person for Tournament `n`: the one issued first, else `fresh`, which is then kept. */
  nullifier(provider: string, person: string, n: bigint, fresh: string): Promise<string>;
}

export const rpcKycStore = (rpc: Rpc): KycStore => ({
  async putSession(session, wallet, provider) {
    await rpc("kyc_session_put", { p_session: session, p_wallet: wallet, p_provider: provider });
  },
  result: async (session, status, person, at) => ((await rpc("kyc_session_result", { p_session: session, p_status: status, p_person: person, p_at: at })) as string | null) ?? null,
  session: async (session) => ((await rpc("kyc_session_of", { p_session: session })) as { wallet: string; status: string; verified: boolean } | null) ?? null,
  identity: async (wallet, provider) => ((await rpc("kyc_identity_of", { p_wallet: wallet, p_provider: provider })) as string | null) ?? null,
  nullifier: async (provider, person, n, fresh) => (await rpc("kyc_nullifier", { p_provider: provider, p_person: person, p_n: n.toString(), p_nullifier: fresh })) as string,
});

/** In-process store for local dev without Supabase and for tests; same rules as the SQL. */
export class MemoryKycStore implements KycStore {
  private sessions = new Map<string, { wallet: string; provider: string; status: KycStatus; person: string | null; verifiedSeq: number | null; at: number | null }>();
  private nullifiers = new Map<string, string>();
  private seq = 0;
  async putSession(session: string, wallet: string, provider: string) {
    if (!this.sessions.has(session)) this.sessions.set(session, { wallet, provider, status: "pending", person: null, verifiedSeq: null, at: null });
  }
  async result(session: string, status: KycStatus, person: string | null, at: number | null) {
    const s = this.sessions.get(session);
    if (!s) return null;
    if (status === "verified" && !person) throw new Error("a verified ID check needs the person");
    if (at !== null && s.at !== null && at < s.at) return s.wallet;
    s.verifiedSeq = status !== "verified" ? null : s.status === "verified" ? s.verifiedSeq : ++this.seq;
    s.status = status;
    s.person = status === "verified" ? person : null;
    s.at = at ?? s.at;
    return s.wallet;
  }
  async session(session: string) {
    const s = this.sessions.get(session);
    return s ? { wallet: s.wallet, status: s.status, verified: (await this.identity(s.wallet, s.provider)) !== null } : null;
  }
  async identity(wallet: string, provider: string) {
    let first: { person: string | null; verifiedSeq: number | null } | null = null;
    for (const s of this.sessions.values()) if (s.wallet === wallet && s.provider === provider && s.status === "verified" && (!first || s.verifiedSeq! < first.verifiedSeq!)) first = s;
    return first?.person ?? null;
  }
  async nullifier(provider: string, person: string, n: bigint, fresh: string) {
    const key = JSON.stringify([provider, person, n.toString()]);
    if (!this.nullifiers.has(key)) this.nullifiers.set(key, fresh);
    return this.nullifiers.get(key)!;
  }
}
