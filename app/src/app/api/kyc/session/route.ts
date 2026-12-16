import { kycDeps, kycRoute, originOf } from "@/server/kyc/env";
import { checkStatus } from "@/server/kyc/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Where an ID check stands, by its session id. */
export const GET = (request: Request) => kycRoute("kyc session", () => checkStatus(kycDeps(originOf(request)), new URL(request.url).searchParams.get("session")));
