import type { PublicKey } from "@solana/web3.js";
import { CORE_PROGRAM_ID } from "@/lib/chain/core-ix";
import { decodeMatch } from "@/lib/chain/core/state";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { SEATS_PER_PAGE, decodeCar, decodeSeatMark, decodeSeatPage, seatMarkPda, seatPagePda, type SeatMarkView, type SeatPageView } from "@/lib/chain/many-seat";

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

const MANY_SEAT_DISC = Buffer.from((coreIdl as { accounts: { name: string; discriminator: number[] }[] }).accounts.find((a) => a.name === "ManySeatMatch")!.discriminator);
/** Whether the account is a many-seat car (Railcar's Match). */
export const isManySeat = (a: MatchAccount): boolean => a.owner.equals(CORE_PROGRAM_ID) && Buffer.from(a.data.subarray(0, 8)).equals(MANY_SEAT_DISC);

/**
 * Whether the car names `signer` as the seat key of `account`'s seat: the Account's seat mark gives the seat, its page the
 * seat's Player and key. Read with the app's one seat-page decoder.
 *
 * `cleanup` is for the steps that only move the Player's own refund or rent (the refund of a page, the closes of a seat's
 * mark and page): the seat keeps vouching after it was refunded, and, once its mark is closed, through the page that still
 * names the Player and the key. A seat that stepped off is empty and has nothing left to clean.
 */
export async function carNamesSeatKey(read: (k: PublicKey) => Promise<MatchAccount | null>, car: PublicKey, account: PublicKey, signer: PublicKey, cleanup = false): Promise<boolean> {
  const live = (s: SeatPageView["seats"][number]) => (cleanup ? s.state !== "empty" : s.seated);
  const names = (s: SeatPageView["seats"][number] | undefined) => !!s && live(s) && s.player.equals(account) && s.signer.equals(signer);
  const readPage = async (index: number): Promise<SeatPageView | null> => {
    const info = await read(seatPagePda(car, index));
    if (!info || !info.owner.equals(CORE_PROGRAM_ID)) return null;
    try {
      return decodeSeatPage(info.data);
    } catch {
      return null;
    }
  };
  const markInfo = await read(seatMarkPda(car, account));
  if (!markInfo || !markInfo.owner.equals(CORE_PROGRAM_ID)) {
    if (!cleanup) return false;
    const carInfo = await read(car);
    if (!carInfo || !isManySeat(carInfo)) return false;
    let pages: number;
    try {
      pages = decodeCar(car, carInfo.data).pages;
    } catch {
      return false;
    }
    for (let i = 0; i < pages; i++) if ((await readPage(i))?.seats.some(names)) return true;
    return false;
  }
  let mark: SeatMarkView;
  try {
    mark = decodeSeatMark(markInfo.data);
  } catch {
    return false;
  }
  if (!mark.matchKey.equals(car) || !mark.account.equals(account)) return false;
  const page = await readPage(Math.floor(mark.seat / SEATS_PER_PAGE));
  return names(page?.seats.find((x) => x.index === mark.seat));
}
