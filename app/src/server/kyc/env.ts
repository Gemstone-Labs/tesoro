import "server-only";
import { Connection, type Keypair } from "@solana/web3.js";
import { activeCluster } from "@/lib/cluster-settings";
import { baseRpc } from "@/lib/chain/rpc-config";
import { solanaKeypair } from "../keys";
import { DemoHttpError, NonceStore } from "../request-auth";
import { testKycProvider, type KycProvider } from "./provider";
import type { KycDeps } from "./routes";
import { MemoryKycStore, rpcKycStore, type KycStore } from "./store";

/**
 * The ID check from the server's env:
 * - `KYC_PROVIDER`: `test` (the test double; refused on mainnet) or unset (off: every route answers "not available yet").
 *   A real provider is the founders' choice and plugs in here.
 * - `KYC_WEBHOOK_SECRET`: the test double's callback secret.
 * - `KYC_NULLIFIER_SECRET`: 64 hex characters; changing it gives every person new nullifiers.
 * - `TESORO_KYC_SECRET_KEY` (or the file at `TESORO_KYC_KEYPAIR`, default `~/.config/tesoro/kyc.json`): Config `kyc_authority`.
 *   It must hold no SOL: the co-sign route signs nothing while it does.
 */
const shared = globalThis as { tesoroKycMemory?: MemoryKycStore; tesoroKycNonces?: NonceStore };

function store(): KycStore {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return rpcKycStore(async (fn, args) => (await import("../history/db")).supabaseRpc(fn, args));
  }
  if (process.env.NODE_ENV === "production") throw new Error("ID check storage is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  return (shared.tesoroKycMemory ??= new MemoryKycStore());
}

function provider(origin: string): KycProvider | null {
  const name = process.env.KYC_PROVIDER?.trim();
  if (!name) return null;
  if (name !== "test") throw new Error(`KYC_PROVIDER=${name} is not a provider this server knows`);
  if (activeCluster().id === "mainnet") throw new Error("The test ID check cannot run on mainnet");
  const secret = process.env.KYC_WEBHOOK_SECRET;
  if (!secret) throw new Error("KYC_PROVIDER=test needs KYC_WEBHOOK_SECRET");
  return testKycProvider(secret, `${origin}/tournament/id-check`);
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

function nullifierSecret(): Uint8Array {
  const hex = process.env.KYC_NULLIFIER_SECRET?.trim() ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new DemoHttpError(503, "kyc-off", "The ID check is not available yet.");
  return Buffer.from(hex, "hex");
}

let conn: Connection | null = null;
const connection = () => (conn ??= new Connection(baseRpc(process.env.TESORO_BASE_RPC), { commitment: "confirmed" }));

/** The routes' deps; the keys load on first use, so the status and webhook routes work without them. */
export function kycDeps(origin: string): KycDeps {
  const p = provider(origin);
  return {
    provider: p,
    nonces: (shared.tesoroKycNonces ??= new NonceStore()),
    returnUrl: `${origin}/tournament/claim`,
    testSecret: p?.name === "test" ? (process.env.KYC_WEBHOOK_SECRET ?? null) : null,
    get kyc() {
      return kycKey();
    },
    get nullifierSecret() {
      return nullifierSecret();
    },
    store: store(),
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
