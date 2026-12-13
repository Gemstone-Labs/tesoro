import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The ID-check provider, behind one interface: Didit (`didit.ts`, the founders' choice on 2026-12-13) or the test double
 * below (never on mainnet). The provider sees the person; Tesoro keeps only a reference to them (`person`).
 */
export interface KycProvider {
  /** Stored with each session; a real provider's name, or "test". */
  name: string;
  /** Starts a check for `wallet`. The Player continues at `url`, which brings them back to `returnUrl`. */
  start(o: { wallet: string; returnUrl: string }): Promise<{ session: string; url: string }>;
  /** A provider callback, raw. Throws `KycWebhookRefused` unless it is authentic; null for a callback that changes nothing. */
  webhook(headers: Headers, body: string): Promise<KycResult | null>;
}

export type KycStatus = "pending" | "verified" | "rejected";

export interface KycResult {
  session: string;
  status: KycStatus;
  /** The provider's stable reference to the person; required when verified. */
  person: string | null;
  /** When the provider made this change (ms), to order its events; null when it gives no time. */
  at: number | null;
}

export class KycWebhookRefused extends Error {}

export const TEST_SIGNATURE_HEADER = "x-tesoro-kyc-signature";

/** HMAC-SHA256 of the body with the webhook secret, hex: how the test provider signs its callback. */
export const testWebhookSignature = (secret: string, body: string) => createHmac("sha256", secret).update(body).digest("hex");

/**
 * The test double: `start` sends the Player to Tesoro's own test page, where they approve or reject the check as a
 * made-up person; that page posts a callback signed with the webhook secret, the same way a provider would.
 */
export function testKycProvider(webhookSecret: string, testPage: string): KycProvider {
  return {
    name: "test",
    async start({ returnUrl }) {
      const session = randomBytes(16).toString("hex");
      const url = new URL(testPage);
      url.searchParams.set("session", session);
      url.searchParams.set("return", returnUrl);
      return { session, url: url.toString() };
    },
    async webhook(headers, body) {
      const given = Buffer.from(headers.get(TEST_SIGNATURE_HEADER) ?? "", "hex");
      const want = Buffer.from(testWebhookSignature(webhookSecret, body), "hex");
      if (given.length !== want.length || !timingSafeEqual(given, want)) throw new KycWebhookRefused("bad signature");
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        throw new KycWebhookRefused("not JSON");
      }
      const p = parsed as Partial<KycResult>;
      if (typeof p.session !== "string" || !["pending", "verified", "rejected"].includes(p.status as string)) throw new KycWebhookRefused("malformed");
      const person = typeof p.person === "string" && p.person ? p.person : null;
      if (p.status === "verified" && !person) throw new KycWebhookRefused("verified without a person");
      return { session: p.session, status: p.status as KycStatus, person, at: null };
    },
  };
}
