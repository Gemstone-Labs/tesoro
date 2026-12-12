import { createHmac } from "node:crypto";

/**
 * The identity nullifier of a person in Tournament `n`: HMAC-SHA256 under the server's secret of a domain tag, `n` (u64
 * little-endian) and the provider's person reference. The same person gets the same nullifier in one Tournament, so a
 * second big-prize claim fails on chain (the nullifier PDA exists); without the secret no two Tournaments' nullifiers can
 * be linked, and none can be traced to the person.
 */
export function nullifierOf(secret: Uint8Array, person: string, n: bigint): Uint8Array {
  const le = Buffer.alloc(8);
  le.writeBigUInt64LE(n);
  return new Uint8Array(createHmac("sha256", secret).update("tesoro-kyc-nullifier-v1").update(le).update(person, "utf8").digest());
}
