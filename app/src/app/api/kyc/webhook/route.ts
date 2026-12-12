import { kycDeps, kycRoute, originOf } from "@/server/kyc/env";
import { receiveKycWebhook } from "@/server/kyc/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The provider's callback with a check's result. */
export const POST = (request: Request) => kycRoute("kyc webhook", async () => receiveKycWebhook(kycDeps(originOf(request)), request.headers, await request.text()));
