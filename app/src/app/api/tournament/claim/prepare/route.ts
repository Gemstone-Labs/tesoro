import { kycDeps, kycRoute, originOf } from "@/server/kyc/env";
import { prepare } from "@/server/kyc/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A verified winner's nullifier and expiry for Tournament `id`, signed for by the wallet. */
export const POST = (request: Request) => kycRoute("claim prepare", async () => prepare(kycDeps(originOf(request)), await request.json().catch(() => null), request.headers.get("authorization")));
