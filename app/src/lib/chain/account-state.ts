import type { PublicKey, AccountInfo } from "@solana/web3.js";
import { readWallet } from "./core/state";
import type { AccountSnapshot } from "./read";

type Info = AccountInfo<Buffer> | null;

/** Where an Account's state is read from: the browser (its own connection) or the server route (its own connection). */
export interface StateSource {
  /** Raw accounts in key order, null where missing. At most 100 keys. */
  infos(keys: PublicKey[]): Promise<Info[]>;
  balance(authority: PublicKey): Promise<number>;
}

/**
 * The Account without its Matches (`matchesLoaded` false): SOL and the wallet (Gemas, USDO, USDC, this Tournament's TXP,
 * the Tournament and the Config), all of it from two batched reads of tesoro_core's accounts and the wallet's token accounts.
 */
export async function readAccountState(src: StateSource, authority: PublicKey, accountKey: PublicKey): Promise<AccountSnapshot> {
  const [wallet, lamports] = await Promise.all([
    readWallet({ getMultipleAccountsInfo: (keys) => src.infos([...keys]) as never }, authority),
    src.balance(authority).catch(() => 0),
  ]);
  return {
    exists: wallet.account !== null,
    accountKey,
    lamports,
    wallet,
    ownTotal: 0n,
    wonTotal: 0n,
    reservedTotal: 0n,
    ticketNeed: 0n,
    feeTotal: 0n,
    stores: null,
    holdings: [],
    positions: [],
    matches: [],
    matchesLoaded: false,
    market: null,
    funded: [],
    fetchedAt: Date.now(),
  };
}
