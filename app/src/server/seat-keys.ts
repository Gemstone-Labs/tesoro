import type { PublicKey } from "@solana/web3.js";
import { CORE_PROGRAM_ID } from "@/lib/chain/core-ix";
import { decodeMatch } from "@/lib/chain/core/state";

export interface MatchSide {
  /** The side's Account key. */
  player: PublicKey;
  /** The seat key that co-signed the entry (the wallet when it named none). */
  signer: PublicKey;
}

/** The Match's entered sides, A first (empty when the data is not a MatchState). */
export function matchSides(data: Uint8Array): MatchSide[] {
  try {
    const m = decodeMatch(data);
    return [m.a, m.b].flatMap((p) => (p ? [{ player: p.player, signer: p.signer }] : []));
  } catch {
    return [];
  }
}

export interface MatchAccount {
  owner: PublicKey;
  data: Uint8Array;
}

/**
 * Whether the Match names `signer` as the seat key of `account`'s side (side A only with `openerOnly`). Nothing here derives
 * an Account from a key: the Account comes from the request's wallet and the Match must name both.
 */
export function matchNamesSeatKey(match: MatchAccount | null, account: PublicKey, signer: PublicKey, openerOnly = false): boolean {
  if (!match || !match.owner.equals(CORE_PROGRAM_ID)) return false;
  const sides = matchSides(match.data);
  return (openerOnly ? sides.slice(0, 1) : sides).some((side) => side.player.equals(account) && side.signer.equals(signer));
}
