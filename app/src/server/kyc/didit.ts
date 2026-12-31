import { createHmac, timingSafeEqual } from "node:crypto";
import { KycWebhookRefused, type KycProvider, type KycResult, type KycStatus } from "./provider";
import { fetchInTime } from "@/lib/time-limit";

/**
 * Didit (https://docs.didit.me), the founders' ID check (ticket 21, 2026-12-13). A session starts on Didit's hosted page
 * for one workflow. Didit's `status.updated` callback, signed with the webhook destination's secret, only says which
 * session changed: the result is read from Didit's API when the callback arrives, so callbacks that come late, twice or
 * out of order all leave the session as Didit holds it. A sandbox application runs the same API with its own key.
 */
export interface DiditOptions {
  apiKey: string;
  workflowId: string;
  /** The webhook destination's `secret_shared_key`. */
  webhookSecret: string;
  /** Keys the person reference. Never change it: a person verified before and after would count as two. */
  personSecret: () => Uint8Array;
  /** The Didit application the API key belongs to; callbacks from the other one are refused. */
  environment: "sandbox" | "live";
  fetch?: typeof fetch;
  /** Milliseconds since the epoch. */
  clock?: () => number;
}

const API = "https://verification.didit.me/v3";

/**
 * How old a signed callback may be. Didit retries a failed delivery twice, minutes apart, so this is wide; a replayed
 * callback changes nothing anyway, since the result is read from Didit.
 */
export const MAX_CALLBACK_AGE_SECS = 60 * 60;

const STATUSES: Record<string, KycStatus> = {
  "Not Started": "pending",
  "In Progress": "pending",
  "In Review": "pending",
  "Awaiting User": "pending",
  Resubmitted: "pending",
  Approved: "verified",
  Declined: "rejected",
  Expired: "rejected",
  Abandoned: "rejected",
  // An approved check whose document has since expired: the identity it gave is withdrawn until a fresh check.
  "Kyc Expired": "rejected",
};

type Decision = { status?: unknown; id_verifications?: unknown; id_verification?: unknown };

const signedWith = (secret: string, body: string, given: string | null) => {
  if (!given || !/^[0-9a-f]{64}$/i.test(given)) return false;
  return timingSafeEqual(Buffer.from(given, "hex"), createHmac("sha256", secret).update(body).digest());
};

/**
 * The person behind a document: an HMAC of its issuing state and number under the server's secret. The same document
 * from any wallet gives the same person, so one person's big prizes in a Tournament share one nullifier; nothing of the
 * document is stored, and without the secret the reference cannot be traced to it. Two different documents of one
 * person (a passport and an ID card) count as two people.
 */
function documentPerson(secret: Uint8Array, decision: Decision): string {
  const list = decision.id_verifications;
  const doc = (Array.isArray(list) ? list[0] : decision.id_verification) as { issuing_state?: unknown; document_number?: unknown } | undefined;
  const clean = (v: unknown) => (typeof v === "string" ? v.toUpperCase().replace(/[^0-9A-Z]/g, "") : "");
  const [state, number] = [clean(doc?.issuing_state), clean(doc?.document_number)];
  if (!state || !number) throw new Error("didit: an approved check carries no document number and issuing state; the workflow needs ID verification");
  return `didit:${createHmac("sha256", secret).update(`tesoro-kyc-person-v1\0${state}\0${number}`).digest("hex")}`;
}

export function diditKycProvider(o: DiditOptions): KycProvider {
  const http = o.fetch ?? fetchInTime;
  const clock = o.clock ?? Date.now;
  return {
    name: o.environment === "live" ? "didit" : "didit-sandbox",
    async start({ wallet, returnUrl }) {
      const res = await http(`${API}/session/`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": o.apiKey },
        body: JSON.stringify({ workflow_id: o.workflowId, vendor_data: wallet, callback: returnUrl }),
      });
      const json = (await res.json().catch(() => null)) as { session_id?: unknown; url?: unknown } | null;
      if (!res.ok || typeof json?.session_id !== "string" || typeof json.url !== "string") throw new Error(`didit: creating a session failed (HTTP ${res.status})`);
      return { session: json.session_id, url: json.url };
    },
    async webhook(headers, body): Promise<KycResult | null> {
      if (!signedWith(o.webhookSecret, body, headers.get("x-signature")) && !signedWith(o.webhookSecret, body, headers.get("x-signature-previous"))) throw new KycWebhookRefused("bad signature");
      let p: { webhook_type?: unknown; timestamp?: unknown; environment?: unknown; session_id?: unknown };
      try {
        p = JSON.parse(body);
      } catch {
        throw new KycWebhookRefused("not JSON");
      }
      // The signed body's own dispatch time: the `X-Timestamp` header is outside the raw-body signature.
      const sent = typeof p.timestamp === "number" ? p.timestamp : NaN;
      if (!(Math.abs(clock() / 1000 - sent) <= MAX_CALLBACK_AGE_SECS)) throw new KycWebhookRefused("stale or undated");
      if (p.environment !== o.environment) throw new KycWebhookRefused("another Didit environment");
      if (headers.get("x-didit-test-webhook") === "true" || p.webhook_type !== "status.updated") return null;
      if (typeof p.session_id !== "string" || !/^[\w-]{8,128}$/.test(p.session_id)) throw new KycWebhookRefused("malformed");

      const at = clock();
      const res = await http(`${API}/session/${p.session_id}/decision/`, { headers: { "x-api-key": o.apiKey } });
      const decision = (await res.json().catch(() => null)) as Decision | null;
      if (!res.ok || !decision) throw new Error(`didit: reading a session's decision failed (HTTP ${res.status})`);
      const status = typeof decision.status === "string" ? STATUSES[decision.status] : undefined;
      if (!status) {
        console.warn("didit: a session with an unknown status changed nothing:", typeof decision.status === "string" ? decision.status.slice(0, 40) : typeof decision.status);
        return null;
      }
      const person = status === "verified" ? documentPerson(o.personSecret(), decision) : null;
      return { session: p.session_id, status, person, at };
    },
  };
}
