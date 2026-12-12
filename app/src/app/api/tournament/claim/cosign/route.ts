import { kycDeps, kycRoute, originOf } from "@/server/kyc/env";
import { cosign } from "@/server/kyc/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Adds the ID-check signature to a big-prize claim transaction that passes every check (server/kyc/cosign.ts). */
export const POST = (request: Request) => kycRoute("claim cosign", async () => cosign(kycDeps(originOf(request)), await request.json().catch(() => null)));
