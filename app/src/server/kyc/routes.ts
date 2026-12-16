import { DemoHttpError, NonceStore, verifySignedRequest, type AuthEnv } from "../request-auth";
import { cosignClaim, prepareClaim, type CosignDeps } from "./cosign";
import { KycWebhookRefused, TEST_SIGNATURE_HEADER, testWebhookSignature, type KycProvider } from "./provider";

/**
 * The ID check's routes. `start` and `prepare` are signed by the wallet (scope `tesoro-kyc`), so nobody can tie their own
 * ID to another Player's wallet or read whether a wallet passed. `session` answers only to the session's random id.
 * `cosign` needs no signature of its own: what it signs is useless without the winner's wallet signature.
 */
export interface KycDeps extends CosignDeps {
  provider: KycProvider | null;
  nonces: NonceStore;
  auth?: AuthEnv;
  /** Where the provider sends the Player back (the claim screen). */
  returnUrl: string;
  /** The test provider's webhook secret; set only when the test double is on. */
  testSecret: string | null;
}

const steps = ["start", "prepare"] as const;
const noProvider = () => new DemoHttpError(503, "kyc-off", "The ID check is not available yet.");

export async function startCheck(deps: KycDeps, body: unknown, authorization: string | null): Promise<{ url: string; session: string }> {
  if (!deps.provider) throw noProvider();
  const req = await verifySignedRequest("tesoro-kyc", steps, body, authorization, { nonces: deps.nonces, env: deps.auth });
  if (req.step !== "start") throw new DemoHttpError(400, "bad-request", "Malformed request.");
  const wallet = req.address.toBase58();
  const { session, url } = await deps.provider.start({ wallet, returnUrl: deps.returnUrl });
  await deps.store.putSession(session, wallet, deps.provider.name);
  return { url, session };
}

export async function checkStatus(deps: Pick<KycDeps, "store">, session: string | null): Promise<{ status: string; verified: boolean }> {
  if (!session || !/^[\w-]{8,128}$/.test(session)) throw new DemoHttpError(400, "bad-request", "Malformed session.");
  const s = await deps.store.session(session);
  if (!s) throw new DemoHttpError(404, "unknown-session", "No such ID check.");
  return { status: s.status, verified: s.verified };
}

export async function receiveKycWebhook(deps: Pick<KycDeps, "provider" | "store">, headers: Headers, body: string): Promise<{ ok: true }> {
  if (!deps.provider) throw noProvider();
  let result;
  try {
    result = await deps.provider.webhook(headers, body);
  } catch (e) {
    if (e instanceof KycWebhookRefused) throw new DemoHttpError(401, "unauthorized", "Not allowed.");
    throw e;
  }
  if (result && !(await deps.store.result(result.session, result.status, result.person, result.at))) throw new DemoHttpError(404, "unknown-session", "No such ID check.");
  return { ok: true };
}

export async function prepare(deps: KycDeps, body: unknown, authorization: string | null) {
  const req = await verifySignedRequest("tesoro-kyc", steps, body, authorization, { nonces: deps.nonces, env: deps.auth });
  const n = typeof req.fields.id === "string" && /^[1-9]\d{0,18}$/.test(req.fields.id) ? BigInt(req.fields.id) : null;
  if (req.step !== "prepare" || n === null) throw new DemoHttpError(400, "bad-request", "Malformed request.");
  return prepareClaim(deps, req.address.toBase58(), n);
}

export async function cosign(deps: KycDeps, body: unknown) {
  const tx = (body as { tx?: unknown } | null)?.tx;
  if (typeof tx !== "string" || tx.length > 2_000) throw new DemoHttpError(400, "bad-request", "Malformed request.");
  const out = await cosignClaim(deps, tx);
  return { tx: out.tx };
}

/** The test double's own page posts here to finish a check as a made-up person; signed like a provider's callback. */
export async function completeTestCheck(deps: Pick<KycDeps, "provider" | "store" | "testSecret">, body: unknown): Promise<{ ok: true }> {
  if (!deps.testSecret || deps.provider?.name !== "test") throw new DemoHttpError(404, "not-found", "Not found.");
  const b = body as { session?: unknown; approve?: unknown; person?: unknown } | null;
  if (typeof b?.session !== "string" || typeof b.approve !== "boolean" || (b.approve && (typeof b.person !== "string" || !/^[\w-]{1,64}$/.test(b.person)))) throw new DemoHttpError(400, "bad-request", "Malformed request.");
  const raw = JSON.stringify({ session: b.session, status: b.approve ? "verified" : "rejected", person: b.approve ? `test-${b.person}` : null });
  return receiveKycWebhook(deps, new Headers({ [TEST_SIGNATURE_HEADER]: testWebhookSignature(deps.testSecret, raw) }), raw);
}
