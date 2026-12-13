import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { diditKycProvider, type DiditOptions } from "./didit";
import { KycWebhookRefused } from "./provider";

const SECRET = "didit-destination-secret";
const NOW = 1_797_000_000;

type Decision = { status: string; id_verifications?: unknown[] };
const doc = (document_number = "CAA000000", issuing_state = "ESP") => ({ document_type: "Identity Card", first_name: "Carmen", last_name: "Española", date_of_birth: "1980-01-01", document_number, issuing_state });
const approved = (d = doc()): Decision => ({ status: "Approved", id_verifications: [d] });

/** Didit's API as the server sees it: session creation, and each session's decision as it stands now. */
function provider(o: Partial<DiditOptions> = {}, decisions = new Map<string, Decision>()) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFake = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === "https://verification.didit.me/v3/session/") return Response.json({ session_id: "11111111-2222-3333-4444-555555555555", session_token: "tok", url: "https://verify.didit.me/session/tok" }, { status: 201 });
    const id = /\/v3\/session\/([^/]+)\/decision\/$/.exec(url)?.[1];
    const d = id && decisions.get(id);
    return d ? Response.json({ session_id: id, ...d }) : Response.json({ detail: "Not found." }, { status: 404 });
  }) as typeof fetch;
  let clock = NOW * 1000;
  const p = diditKycProvider({ apiKey: "api-key", workflowId: "wf-1", webhookSecret: SECRET, personSecret: () => new Uint8Array(32).fill(7), environment: "sandbox", fetch: fetchFake, clock: () => (clock += 1), ...o });
  return { p, calls, decisions };
}

/** A Didit `status.updated` callback, signed the way Didit signs `X-Signature`: HMAC-SHA256 of the raw body, hex. */
function callback(fields: Record<string, unknown>, secret = SECRET, header = "x-signature") {
  const body = JSON.stringify({ event_id: "evt-1", webhook_type: "status.updated", timestamp: NOW, created_at: NOW - 5, environment: "sandbox", session_id: "session-1", status: "Approved", ...fields });
  const headers = new Headers({ [header]: createHmac("sha256", secret).update(body).digest("hex"), "x-timestamp": String(NOW) });
  return [headers, body] as const;
}

const outcome = async (p: Promise<unknown>) => p.then(() => "accepted", (e) => (e instanceof KycWebhookRefused ? "refused" : `threw: ${(e as Error).message}`));

describe("the Didit ID check", () => {
  it("starts a Didit session for the wallet that comes back to the claim screen", async () => {
    const { p, calls } = provider();
    expect(await p.start({ wallet: "wallet-a", returnUrl: "https://app.test/tournament/claim" })).toEqual({ session: "11111111-2222-3333-4444-555555555555", url: "https://verify.didit.me/session/tok" });
    expect(calls).toHaveLength(1);
    expect(calls[0].init?.method).toBe("POST");
    expect(new Headers(calls[0].init?.headers).get("x-api-key")).toBe("api-key");
    expect(JSON.parse(calls[0].init?.body as string)).toEqual({ workflow_id: "wf-1", vendor_data: "wallet-a", callback: "https://app.test/tournament/claim" });
  });

  it("fails a start Didit refuses, without echoing the API key", async () => {
    const { p } = provider({ fetch: (async () => Response.json({ detail: "Invalid API key" }, { status: 401 })) as typeof fetch });
    const err = await p.start({ wallet: "wallet-a", returnUrl: "https://app.test/tournament/claim" }).catch((e: Error) => e);
    expect((err as Error).message).toContain("401");
    expect((err as Error).message).not.toContain("api-key");
  });

  it("is named by its environment, so a sandbox identity never counts for a live check", () => {
    expect(provider().p.name).toBe("didit-sandbox");
    expect(provider({ environment: "live" }).p.name).toBe("didit");
  });

  it("verifies a check as a person keyed by the document, never carrying the document itself", async () => {
    const { p, decisions, calls } = provider();
    decisions.set("session-1", approved()).set("session-2", approved(doc("caa-000 000", "esp"))).set("session-3", approved(doc("CAA000001"))).set("session-4", approved(doc("CAA000000", "PRT")));
    const r = await p.webhook(...callback({}));
    expect(r).toMatchObject({ session: "session-1", status: "verified" });
    expect(new Headers(calls[0].init?.headers).get("x-api-key")).toBe("api-key");
    expect(r!.person).toMatch(/^didit:[0-9a-f]{64}$/);
    expect(r!.person).not.toContain("CAA000000");

    // The same document from another wallet's session is the same person, however its number is spaced or cased.
    expect((await p.webhook(...callback({ session_id: "session-2" })))!.person).toBe(r!.person);
    expect((await p.webhook(...callback({ session_id: "session-3" })))!.person).not.toBe(r!.person);
    expect((await p.webhook(...callback({ session_id: "session-4" })))!.person).not.toBe(r!.person);
  });

  it("takes the result from the session as Didit holds it when the callback arrives, so a late callback cannot undo a revocation", async () => {
    const { p, decisions } = provider();
    decisions.set("session-1", approved());
    const first = await p.webhook(...callback({ status: "Approved" }));
    decisions.set("session-1", { status: "Declined" });
    const revoked = await p.webhook(...callback({ status: "Declined" }));
    const lateRetry = await p.webhook(...callback({ status: "Approved" }));
    expect([first!.status, revoked!.status, lateRetry!.status]).toEqual(["verified", "rejected", "rejected"]);
    expect(first!.at! < revoked!.at! && revoked!.at! < lateRetry!.at!).toBe(true);
  });

  it("maps every Didit status to pending, verified or rejected; a revoked or expired approval is rejected", async () => {
    const { p, decisions } = provider();
    const status = async (s: string) => (decisions.set("session-1", { status: s }), (await p.webhook(...callback({})))?.status);
    for (const s of ["Declined", "Kyc Expired", "Expired", "Abandoned"]) expect(await status(s)).toBe("rejected");
    for (const s of ["Not Started", "In Progress", "In Review", "Awaiting User", "Resubmitted"]) expect(await status(s)).toBe("pending");
    expect(await status("Something New")).toBeUndefined();
  });

  it("takes only callbacks signed with the destination secret, current or just rotated", async () => {
    const { p, decisions } = provider();
    decisions.set("session-1", approved());
    expect(await outcome(p.webhook(...callback({}, "another-secret")))).toBe("refused");
    const [headers, body] = callback({});
    expect(await outcome(p.webhook(new Headers(), body))).toBe("refused");
    expect(await outcome(p.webhook(headers, body.replace("session-1", "session-9")))).toBe("refused");
    expect(await outcome(p.webhook(...callback({}, SECRET, "x-signature-previous")))).toBe("accepted");
  });

  it("refuses a callback older than an hour, or from the other environment", async () => {
    const { p, decisions } = provider();
    decisions.set("session-1", approved());
    expect(await outcome(p.webhook(...callback({ timestamp: NOW - 3_601 })))).toBe("refused");
    expect(await outcome(p.webhook(...callback({ timestamp: NOW - 3_000 })))).toBe("accepted");
    expect(await outcome(p.webhook(...callback({ environment: "live" })))).toBe("refused");
    const live = provider({ environment: "live" }, decisions).p;
    expect(await outcome(live.webhook(...callback({})))).toBe("refused");
    expect(await outcome(live.webhook(...callback({ environment: "live" })))).toBe("accepted");
  });

  it("changes nothing for other events and Didit's test deliveries, and asks Didit nothing for them", async () => {
    const { p, calls } = provider();
    expect(await p.webhook(...callback({ webhook_type: "data.updated" }))).toBeNull();
    const [headers, body] = callback({});
    headers.set("x-didit-test-webhook", "true");
    expect(await p.webhook(headers, body)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("fails loudly, without the person's details, when Didit's answer cannot name the person", async () => {
    const { p, decisions } = provider();
    expect(await outcome(p.webhook(...callback({})))).toMatch(/^threw: .*404/);
    decisions.set("session-1", { status: "Approved", id_verifications: [] });
    expect(await outcome(p.webhook(...callback({})))).toMatch(/^threw: /);
    decisions.set("session-1", approved(doc("")));
    const msg = await outcome(p.webhook(...callback({})));
    expect(msg).toMatch(/^threw: /);
    expect(msg).not.toContain("Carmen");
  });
});
