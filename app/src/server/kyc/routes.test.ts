import { Keypair } from "@solana/web3.js";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import { newNonce, signedMessage, type SignedFields } from "../../lib/chain/signed-request";
import { NonceStore, type AuthEnv } from "../request-auth";
import { TEST_SIGNATURE_HEADER, testKycProvider, testWebhookSignature } from "./provider";
import { checkStatus, completeTestCheck, prepare, receiveKycWebhook, startCheck, type KycDeps } from "./routes";
import { MemoryKycStore } from "./store";

const dev: AuthEnv = { production: false, devWallet: true, verifyToken: async () => null };
const SECRET = "webhook-secret";

function deps(o: Partial<KycDeps> = {}): KycDeps {
  return {
    provider: testKycProvider(SECRET, "http://localhost/tournament/id-check"),
    nonces: new NonceStore(),
    auth: dev,
    returnUrl: "http://localhost/tournament/claim",
    testSecret: SECRET,
    kyc: Keypair.generate(),
    nullifierSecret: new Uint8Array(32).fill(1),
    store: new MemoryKycStore(),
    kycBalance: async () => 0,
    now: () => Math.floor(Date.now() / 1000),
    ...o,
  };
}

function signed(kp: Keypair, step: string, fields: SignedFields = {}) {
  const ts = Date.now();
  const nonce = newNonce();
  const address = kp.publicKey.toBase58();
  const signature = Buffer.from(nacl.sign.detached(new TextEncoder().encode(signedMessage("tesoro-kyc", step, address, ts, nonce, fields)), kp.secretKey)).toString("base64");
  return { step, address, ts, nonce, signature, ...fields };
}

const code = async (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code);

describe("the ID check routes", () => {
  it("starts a check for the signing wallet, verifies it from the provider's callback, then prepares its claim", async () => {
    const d = deps();
    const ana = Keypair.generate();
    const { url, session } = await startCheck(d, signed(ana, "start"), null);
    expect(new URL(url).searchParams.get("session")).toBe(session);
    expect(await checkStatus(d, session)).toEqual({ status: "pending", verified: false });

    expect(await code(prepare(d, signed(ana, "prepare", { id: "3" }), null))).toBe("not-verified");
    await completeTestCheck(d, { session, approve: true, person: "ana" });
    expect(await checkStatus(d, session)).toEqual({ status: "verified", verified: true });
    const claim = await prepare(d, signed(ana, "prepare", { id: "3" }), null);
    expect(claim.nullifier).toMatch(/^[0-9a-f]{64}$/);
    expect(claim.kyc).toBe(d.kyc.publicKey.toBase58());
  });

  it("refuses a start or a prepare the wallet did not sign, or one signed for another step", async () => {
    const d = deps();
    const ana = Keypair.generate();
    const forged = { ...signed(Keypair.generate(), "start"), address: ana.publicKey.toBase58() };
    expect(await code(startCheck(d, forged, null))).toBe("bad-signature");
    expect(await code(startCheck(d, signed(ana, "prepare", { id: "3" }), null))).toBe("bad-request");
    expect(await code(prepare(d, signed(ana, "prepare", { id: "0" }), null))).toBe("bad-request");
    const once = signed(ana, "start");
    await startCheck(d, once, null);
    expect(await code(startCheck(d, once, null))).toBe("replayed");
  });

  it("takes only callbacks signed with the provider's secret, for sessions it started", async () => {
    const d = deps();
    const { session } = await startCheck(d, signed(Keypair.generate(), "start"), null);
    const body = JSON.stringify({ session, status: "verified", person: "p1" });
    expect(await code(receiveKycWebhook(d, new Headers({ [TEST_SIGNATURE_HEADER]: testWebhookSignature("wrong", body) }), body))).toBe("unauthorized");
    expect(await code(receiveKycWebhook(d, new Headers(), body))).toBe("unauthorized");
    const unknown = JSON.stringify({ session: "nobody-started-this", status: "verified", person: "p1" });
    expect(await code(receiveKycWebhook(d, new Headers({ [TEST_SIGNATURE_HEADER]: testWebhookSignature(SECRET, unknown) }), unknown))).toBe("unknown-session");
    await receiveKycWebhook(d, new Headers({ [TEST_SIGNATURE_HEADER]: testWebhookSignature(SECRET, body) }), body);
    expect((await checkStatus(d, session)).verified).toBe(true);
  });

  it("is off without a provider, and the test page only with the test double", async () => {
    expect(await code(startCheck(deps({ provider: null }), signed(Keypair.generate(), "start"), null))).toBe("kyc-off");
    expect(await code(completeTestCheck(deps({ testSecret: null }), { session: "x", approve: false }))).toBe("not-found");
  });
});
