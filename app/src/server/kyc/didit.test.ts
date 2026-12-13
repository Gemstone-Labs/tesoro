import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { diditKycProvider, type DiditOptions } from "./didit";
import { KycWebhookRefused } from "./provider";

const SECRET = "didit-destination-secret";
const NOW = 1_797_000_000;

function provider(o: Partial<DiditOptions> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ session_id: "11111111-2222-3333-4444-555555555555", session_token: "tok", url: "https://verify.didit.me/session/tok", status: "Not Started" }, { status: 201 });
  }) as typeof fetch;
  const p = diditKycProvider({ apiKey: "api-key", workflowId: "wf-1", webhookSecret: SECRET, personSecret: () => new Uint8Array(32).fill(7), allowSandbox: true, fetch: fetchFake, now: () => NOW, ...o });
  return { p, calls };
}

/** A Didit `status.updated` callback, signed the way Didit signs `X-Signature`: HMAC-SHA256 of the raw body, hex. */
function callback(fields: Record<string, unknown>, secret = SECRET, header = "x-signature") {
  const body = JSON.stringify({ event_id: "evt-1", webhook_type: "status.updated", timestamp: NOW, created_at: NOW - 5, environment: "sandbox", session_id: "sess-1", vendor_data: "wallet-a", ...fields });
  const headers = new Headers({ [header]: createHmac("sha256", secret).update(body).digest("hex"), "x-timestamp": String(NOW) });
  return [headers, body] as const;
}

const approved = (doc: Record<string, unknown> = { document_number: "CAA000000", issuing_state: "ESP" }) => ({
  status: "Approved",
  decision: { id_verifications: [{ document_type: "Identity Card", first_name: "Carmen", last_name: "Española", date_of_birth: "1980-01-01", ...doc }] },
});

const refused = async (p: Promise<unknown>) => p.then(() => "accepted", (e) => (e instanceof KycWebhookRefused ? "refused" : `threw: ${(e as Error).message}`));

describe("the Didit ID check", () => {
  it("starts a Didit session for the wallet that comes back to the claim screen", async () => {
    const { p, calls } = provider();
    expect(await p.start({ wallet: "wallet-a", returnUrl: "https://app.test/tournament/claim" })).toEqual({ session: "11111111-2222-3333-4444-555555555555", url: "https://verify.didit.me/session/tok" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://verification.didit.me/v3/session/");
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("x-api-key")).toBe("api-key");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ workflow_id: "wf-1", vendor_data: "wallet-a", callback: "https://app.test/tournament/claim" });
  });

  it("fails a start Didit refuses, without echoing the API key", async () => {
    const { p } = provider({ fetch: (async () => Response.json({ detail: "Invalid API key" }, { status: 401 })) as typeof fetch });
    const err = await p.start({ wallet: "wallet-a", returnUrl: "https://app.test/tournament/claim" }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("401");
    expect((err as Error).message).not.toContain("api-key");
  });

  it("verifies an approved check as a person keyed by the document, never carrying the document itself", async () => {
    const { p } = provider();
    const r = await p.webhook(...callback(approved()));
    expect(r).toMatchObject({ session: "sess-1", status: "verified", at: (NOW - 5) * 1000 });
    expect(r!.person).toMatch(/^didit:[0-9a-f]{64}$/);
    expect(r!.person).not.toContain("CAA000000");

    // The same document from another wallet's session is the same person, however its number is spaced or cased.
    const again = await p.webhook(...callback({ ...approved({ document_number: "caa-000 000", issuing_state: "esp" }), session_id: "sess-2", vendor_data: "wallet-b" }));
    expect(again!.person).toBe(r!.person);
    const other = await p.webhook(...callback({ ...approved({ document_number: "CAA000001", issuing_state: "ESP" }), session_id: "sess-3" }));
    expect(other!.person).not.toBe(r!.person);
    const otherState = await p.webhook(...callback({ ...approved({ document_number: "CAA000000", issuing_state: "PRT" }), session_id: "sess-4" }));
    expect(otherState!.person).not.toBe(r!.person);
  });

  it("maps every Didit status to pending, verified or rejected; a revoked or expired approval is rejected", async () => {
    const { p } = provider();
    const status = async (s: string) => (await p.webhook(...callback({ status: s })))?.status;
    expect(await status("Declined")).toBe("rejected");
    expect(await status("Kyc Expired")).toBe("rejected");
    expect(await status("Expired")).toBe("rejected");
    expect(await status("Abandoned")).toBe("rejected");
    for (const s of ["Not Started", "In Progress", "In Review", "Awaiting User", "Resubmitted"]) expect(await status(s)).toBe("pending");
    expect(await p.webhook(...callback({ status: "Something New" }))).toBeNull();
  });

  it("takes only callbacks signed with the destination secret, current or just rotated", async () => {
    const { p } = provider();
    expect(await refused(p.webhook(...callback(approved(), "another-secret")))).toBe("refused");
    const [headers, body] = callback(approved());
    expect(await refused(p.webhook(new Headers(), body))).toBe("refused");
    expect(await refused(p.webhook(headers, body.replace("CAA000000", "CAA000009")))).toBe("refused");
    expect(await refused(p.webhook(...callback(approved(), SECRET, "x-signature-previous")))).toBe("accepted");
  });

  it("refuses a callback older than an hour, and a sandbox callback where sandbox is not allowed", async () => {
    expect(await refused(provider().p.webhook(...callback({ ...approved(), timestamp: NOW - 3_601 })))).toBe("refused");
    expect(await refused(provider().p.webhook(...callback({ ...approved(), timestamp: NOW - 3_000 })))).toBe("accepted");
    const live = provider({ allowSandbox: false }).p;
    expect(await refused(live.webhook(...callback(approved())))).toBe("refused");
    expect(await refused(live.webhook(...callback({ ...approved(), environment: "live" })))).toBe("accepted");
  });

  it("changes nothing for other events and Didit's test deliveries", async () => {
    const { p } = provider();
    expect(await p.webhook(...callback({ webhook_type: "data.updated", status: "Approved" }))).toBeNull();
    const [headers, body] = callback(approved());
    headers.set("x-didit-test-webhook", "true");
    expect(await p.webhook(headers, body)).toBeNull();
  });

  it("fails loudly, without the person's details, on an approval that carries no document", async () => {
    const { p } = provider();
    expect(await refused(p.webhook(...callback({ status: "Approved", decision: { id_verifications: [] } })))).toMatch(/^threw: /);
    const msg = await refused(p.webhook(...callback(approved({ document_number: "" }))));
    expect(msg).toMatch(/^threw: /);
    expect(msg).not.toContain("Carmen");
  });
});
