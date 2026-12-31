import "server-only";
import { Connection, type Keypair } from "@solana/web3.js";
import { activeCluster } from "@/lib/cluster-settings";
import { baseRpc } from "@/lib/chain/rpc-config";
import { solanaKeypair } from "../keys";
import { requireNamedNetwork } from "../cluster";
import { DemoHttpError, NonceStore } from "../request-auth";
import { kycProviderFromEnv } from "./provider-env";
import type { KycDeps } from "./routes";
import { MemoryKycStore, rpcKycStore, type KycStore } from "./store";
import { openConnection } from "@/lib/chain/connection";

/**
 * The ID check from the server's env. On the test network there is none (`skipIdCheck`): a winner claims straight away.
 * - `KYC_PROVIDER` and the provider's settings: see `kycProviderFromEnv` (`didit`, the test double `test`, or unset = off).
 * - `KYC_NULLIFIER_SECRET`: 64 hex characters, keying nullifiers. Changing it is safe: a person keeps the nullifier first
 *   issued to them for a Tournament.
 * - `KYC_PERSON_SECRET`: 64 hex characters, keying Didit's person references. Never change it: a person verified before
 *   and after the change would count as two and could win two big prizes in one Tournament.
 * - `TESORO_KYC_SECRET_KEY` (or the file at `TESORO_KYC_KEYPAIR`, default `~/.config/tesoro/kyc.json`): Config `kyc_authority`.
 *   It should hold no SOL: the co-sign route warns when it does.
 * - Claims are prepared and signed only once `requireNamedNetwork` has confirmed the cluster and the RPC's network.
 */
const shared = globalThis as { tesoroKycMemory?: MemoryKycStore; tesoroKycNonces?: NonceStore };

function store(): KycStore {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return rpcKycStore(async (fn, args) => (await import("../history/db")).supabaseRpc(fn, args));
  }
  if (process.env.NODE_ENV === "production") throw new Error("ID check storage is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  return (shared.tesoroKycMemory ??= new MemoryKycStore());
}

let key: Keypair | null = null;
function kycKey(): Keypair {
  try {
    return (key ??= solanaKeypair("TESORO_KYC_SECRET_KEY", "TESORO_KYC_KEYPAIR", ".config/tesoro/kyc.json"));
  } catch (e) {
    console.error("kyc: the ID-check key did not load:", e instanceof Error ? e.message.split("\n")[0] : "unknown error");
    throw new DemoHttpError(503, "kyc-off", "The ID check is not available yet.");
  }
}

function hexSecret(name: string): Uint8Array {
  const hex = process.env[name]?.trim() ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new DemoHttpError(503, "kyc-off", "The ID check is not available yet.");
  return Buffer.from(hex, "hex");
}

let conn: Connection | null = null;
const connection = () => (conn ??= openConnection(baseRpc(process.env.TESORO_BASE_RPC)));

/** The routes' deps; the keys load on first use, so the status and webhook routes work without them. */
export function kycDeps(origin: string): KycDeps {
  const p = kycProviderFromEnv(process.env, activeCluster().id, origin, () => hexSecret("KYC_PERSON_SECRET"));
  return {
    provider: p,
    nonces: (shared.tesoroKycNonces ??= new NonceStore()),
    returnUrl: `${origin}/tournament/claim`,
    testSecret: p?.name === "test" ? (process.env.KYC_WEBHOOK_SECRET ?? null) : null,
    get kyc() {
      return kycKey();
    },
    get nullifierSecret() {
      return hexSecret("KYC_NULLIFIER_SECRET");
    },
    store: store(),
    skipIdCheck: activeCluster().id === "test",
    confirmNetwork: () => requireNamedNetwork(baseRpc(process.env.TESORO_BASE_RPC)),
    kycBalance: async () => connection().getBalance(kycKey().publicKey, "confirmed"),
    now: () => Math.floor(Date.now() / 1000),
  };
}

/** A route's answer: the result, or the refusal as `{ error, code }`. */
export async function kycRoute(name: string, work: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(await work(), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof DemoHttpError) return Response.json({ error: e.message, code: e.code }, { status: e.status });
    console.error(name, e);
    return Response.json({ error: "That didn’t go through. Try again in a moment.", code: "error" }, { status: 500 });
  }
}

export const originOf = (request: Request) => {
  const proto = (request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(":", "")).split(",")[0].trim();
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
  return `${proto}://${host}`;
};
