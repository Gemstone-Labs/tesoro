/**
 * Open and join a Match on the paid-entry core: the entry is taken from the Player's Gemas in the same instruction, so an
 * entry is one transaction. The wallet signs it once and names this device's seat key, which plays the Match; the relayer
 * pays when it can, the wallet otherwise. `openEntry` / `joinEntry` are what match-flow.ts (Queue, Challenge) calls.
 */
import { PublicKey } from "@solana/web3.js";
import { isSeatKey, BLOCK_PUZZLE_PROGRAM_ID, type ChainSigner } from "@/games/block-puzzle/chain";
import { cosigned } from "@/lib/seat/cosigned";
import { seatKeys, type SeatKey } from "@/lib/seat/seat-key";
import { countingFor } from "@/lib/seat/signature-counter";
import type { GameId } from "@/lib/mock/types";
import { GEMA } from "./core/money";
import { joinMatchIx, openMatchIx } from "./core/ix";
import { accountPda, matchPda } from "./core/pdas";
import { decodeAccount, decodeMatch } from "./core/state";
import { matchKeyOf, parseMatchKey } from "./match-id";
import type { GetToken } from "./demo-client";
import { sendEntryTx, type MatchRef } from "./entry";
import { GAME_IDS } from "./games";
import { assertGameListed } from "./game-listing";
import { getChain } from "./client";
import { requestTable } from "./sponsor-client";

/** An entry is the wallet's signature: a seat key only plays. */
function walletOnly(signer: ChainSigner): void {
  if (isSeatKey(signer)) throw new Error("An entry is signed by the wallet.");
}

/** The seat key for this Match on this device (made now when there is none), named in the entry. The wallet signs once, the key co-signs. */
async function seatFor(wallet: ChainSigner, matchKey: string): Promise<SeatKey> {
  countingFor(matchKey);
  return seatKeys().forMatch(matchKey, wallet.publicKey);
}

export const matchRefOf = (key: string): MatchRef => {
  const k = parseMatchKey(key);
  if (!k) throw new Error(`Not a Match key: ${key}`);
  return { opener: new PublicKey(k.opener), n: k.n };
};

/** An entry size in whole Gemas (what the pickers show) as the base units the program takes. */
export const entryUnits = (gemas: number): bigint => BigInt(gemas) * GEMA;

interface EntryArgs {
  /** The Player's wallet. */
  signer: ChainSigner;
  getToken: GetToken;
  game: GameId;
  /** Whole Gemas: 1, 5 or 10. */
  entry: number;
  onStep?: (s: string) => void;
}

export interface OpenedEntry {
  key: string;
  sig: string;
}

/** The `n` the next Match this wallet opens gets: its Account's `next_match`. Throws when the Account does not exist. */
async function nextMatchOf(wallet: PublicKey): Promise<bigint> {
  const info = await getChain().base.getAccountInfo(accountPda(wallet), "confirmed");
  if (!info) throw new Error("Your Account isn't set up yet.");
  return decodeAccount(info.data).nextMatch;
}

/**
 * What a new Match records as `meta.asset`: for Hold'em the speed (1, turbo: the 5-level sit-and-go every Hold'em Match plays),
 * 0 otherwise. For Trading Duel 0 is SOL, the only asset it plays.
 */
const matchAsset = (game: GameId): number => (game === "holdem" ? 1 : 0);

/**
 * Opens a Match: public (the Queue) or private (a Challenge: the winner takes both entries, no TXP). `key`: the Match to open, from
 * the Account's counter; the chain refuses it once another Match took that number. `opponent`: the one Account that may join a Challenge.
 */
export async function openEntry(a: EntryArgs & { private: boolean; opponent?: PublicKey; key?: string }): Promise<OpenedEntry> {
  walletOnly(a.signer);
  const game = GAME_IDS[a.game];
  await assertGameListed(getChain().base, game, undefined, a.private);
  const me = accountPda(a.signer.publicKey);
  const n = a.key ? matchRefOf(a.key).n : await nextMatchOf(a.signer.publicKey);
  const key = matchKeyOf({ opener: me.toBase58(), n });
  // the key exists before the Match does, and is kept under the Match's key: a reload finds it again
  const seat = await seatFor(a.signer, key);
  const both = cosigned(a.signer, seat);
  const { sig } = await sendEntryTx(
    both,
    a.getToken,
    async (payer) => [openMatchIx({ payer, wallet: a.signer.publicKey, seat: seat.publicKey, game, entry: entryUnits(a.entry), private: a.private, n, asset: matchAsset(a.game), opponent: a.opponent })],
    { selfPay: both, match: key },
  );
  return { key, sig };
}

/**
 * Joins an open Match on the terms the Player was shown: `entry` and `private` must be the Match's, or the program refuses
 * the join. The join travels with its table assignment when the server can add it; otherwise the seat key asks for the
 * table once the join confirms.
 */
export async function joinEntry(a: EntryArgs & { key: string; private: boolean }): Promise<string> {
  walletOnly(a.signer);
  const ref = matchRefOf(a.key);
  const info = await getChain().base.getAccountInfo(matchPda(ref.opener, ref.n), "confirmed");
  if (!info) throw new Error("This Match does not exist.");
  const m = decodeMatch(info.data);
  const seat = await seatFor(a.signer, a.key);
  const both = cosigned(a.signer, seat);
  const r = await sendEntryTx(
    both,
    a.getToken,
    async (payer) => [joinMatchIx({ payer, wallet: a.signer.publicKey, seat: seat.publicKey, game: m.game, entry: entryUnits(a.entry), private: a.private, opener: ref.opener, n: ref.n })],
    { assign: true, selfPay: both, match: a.key },
  );
  if (r.table) void requestTable(seat, a.getToken, matchPda(ref.opener, ref.n)).catch(() => undefined);
  return r.sig;
}

export { GAME_IDS, BLOCK_PUZZLE_PROGRAM_ID };
export const matchAddress = (m: MatchRef) => matchPda(m.opener, m.n);
