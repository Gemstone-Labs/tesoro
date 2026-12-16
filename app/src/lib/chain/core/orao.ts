/**
 * ORAO VRF classic, the draw's backup randomness, as tesoro_core reads it (`programs/tesoro_core/src/orao.rs`): its request
 * address for a seed, the SOL treasury its network state names, and its fulfilled answer. Any other layout is no answer.
 */
import { PublicKey } from "@solana/web3.js";

export const ORAO_PROGRAM_ID = new PublicKey("VRFzZoJdhFWL8rkvu87LpKM3RbcVezpMEc6X5GVDr7y");
export const ORAO_NETWORK_STATE = new PublicKey("5ER1oENnV4srxYdAynUfRzWeQCPQaqMiAp4VqyMbSqnK");
const REQUEST_SEED = Buffer.from("orao-vrf-randomness-request");

const RANDOMNESS_V2 = Uint8Array.from([139, 239, 184, 215, 227, 86, 191, 226]);
const NETWORK_STATE_DISC = Uint8Array.from([212, 237, 148, 56, 97, 245, 51, 169]);
const TAG_AT = 8;
const SEED_AT = TAG_AT + 1 + 32;
const ANSWER_AT = SEED_AT + 32;
/** A fulfilled `RandomnessV2`: discriminator, tag 1, client, seed, the 64-byte answer. */
export const ORAO_FULFILLED_LEN = ANSWER_AT + 64;
const TREASURY_AT = 8 + 32;

/**
 * What ORAO charges a request's payer while it is unanswered: the 500,000 fee and the 2,258,275 rent of the request account
 * (1,575,900 of it comes back when ORAO answers). The keeper's budget counts an ask at this price.
 */
export const ORAO_UNANSWERED_LAMPORTS = 2_758_275n;

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** ORAO's request account for `seed`. */
export const oraoRequestAddress = (seed: Uint8Array) => PublicKey.findProgramAddressSync([REQUEST_SEED, Buffer.from(seed)], ORAO_PROGRAM_ID)[0];

interface Info {
  owner: PublicKey;
  data: Uint8Array;
}

/** The SOL treasury ORAO's network state names; null when `info` is not ORAO's network state. */
export function oraoTreasury(info: Info | null | undefined): PublicKey | null {
  if (!info || !info.owner.equals(ORAO_PROGRAM_ID) || info.data.length < TREASURY_AT + 32 || !same(info.data.subarray(0, 8), NETWORK_STATE_DISC)) return null;
  return new PublicKey(info.data.subarray(TREASURY_AT, TREASURY_AT + 32));
}

/** ORAO's 64-byte answer for `seed` if `info` holds exactly a fulfilled `RandomnessV2` for it (the caller checks the address). */
export function oraoAnswer(info: Info | null | undefined, seed: Uint8Array): Uint8Array | null {
  if (!info || !info.owner.equals(ORAO_PROGRAM_ID)) return null;
  const d = info.data;
  if (d.length !== ORAO_FULFILLED_LEN || !same(d.subarray(0, TAG_AT), RANDOMNESS_V2) || d[TAG_AT] !== 1) return null;
  if (!same(d.subarray(SEED_AT, ANSWER_AT), seed)) return null;
  return Uint8Array.from(d.subarray(ANSWER_AT));
}

/** The bytes of a fulfilled ORAO answer (tests write it where ORAO would). */
export function oraoFulfilledData(seed: Uint8Array, answer: Uint8Array, client = new Uint8Array(32)): Uint8Array {
  const d = new Uint8Array(ORAO_FULFILLED_LEN);
  d.set(RANDOMNESS_V2, 0);
  d[TAG_AT] = 1;
  d.set(client, TAG_AT + 1);
  d.set(seed, SEED_AT);
  d.set(answer, ANSWER_AT);
  return d;
}

/** The bytes of ORAO's network state naming `treasury` (tests write it where ORAO keeps it). */
export function oraoNetworkStateData(treasury: PublicKey, authority = PublicKey.default): Uint8Array {
  const d = new Uint8Array(TREASURY_AT + 32 + 64);
  d.set(NETWORK_STATE_DISC, 0);
  d.set(authority.toBytes(), 8);
  d.set(treasury.toBytes(), TREASURY_AT);
  return d;
}
