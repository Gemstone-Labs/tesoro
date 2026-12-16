import { PublicKey, type AccountMeta } from "@solana/web3.js";
import { CORE_ID } from "./core/pdas";

/** tesoro_core's program id. */
export const TESORO_CORE_ID = CORE_ID;

export const pda = (seeds: (Buffer | Uint8Array)[], program = TESORO_CORE_ID) => PublicKey.findProgramAddressSync(seeds, program)[0];
export const s = (x: string) => Buffer.from(x);

// The browser Buffer polyfill has no bigint accessors: read and write through DataView.
const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
export const rdU64 = (d: Uint8Array, o: number) => view(d).getBigUint64(o, true);
export const rdI64 = (d: Uint8Array, o: number) => view(d).getBigInt64(o, true);
export const rdU32 = (d: Uint8Array, o: number) => view(d).getUint32(o, true);
export const rdU16 = (d: Uint8Array, o: number) => view(d).getUint16(o, true);
export const u64 = (n: bigint | number) => {
  const b = Buffer.alloc(8);
  view(b).setBigUint64(0, BigInt(n), true);
  return b;
};

export const meta = (pubkey: PublicKey, isWritable = false, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable });
