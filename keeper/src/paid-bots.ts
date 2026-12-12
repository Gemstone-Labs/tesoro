import { GAME_IDS } from "../../app/src/lib/chain/games.ts";
import type { PublicKey } from "@solana/web3.js";
import { buyGemasIxs, cashOutIxs, createAccountIx, joinMatchIx, openMatchIx } from "../../app/src/lib/chain/core/ix.ts";
import { accountPda, usdoMintPda } from "../../app/src/lib/chain/core/pdas.ts";
import type { WalletState } from "../../app/src/lib/chain/core/state.ts";
import { GEMA, publicWinTxp, railcarTxp } from "../../app/src/lib/tournament/rules.ts";
import { rehearsal, USDC } from "./paid-devnet.ts";

export const BOT_PURCHASES = [180n, 180n, 10n, 10n, 10n];
export const rounds = (["block-puzzle", "holdem", "trading-duel", "vanguard"] as const).flatMap(game =>
  [false, false, false, true].map(privateMatch => ({ game, privateMatch, entry: privateMatch ? 5n : 10n })),
);

/** A forecast for the rehearsal, never a substitute for reading the actual draw. */
export function botScores() {
  const txp = BOT_PURCHASES.map(() => 0n);
  rounds.forEach(({ entry, privateMatch }, i) => {
    if (!privateMatch) txp[Math.floor(i / 4) % 2] += publicWinTxp(entry)!;
  });
  railcarTxp(txp.length, 1n, 3)!.forEach((amount, i) => { txp[i + 2] += amount; });
  return txp;
}

export function configFor(state: WalletState) {
  const c = state.config;
  if (!c?.usdcMint.equals(USDC) || !c.usdoMint.equals(usdoMintPda()) || c.purchaseFeeBps !== rehearsal.purchase_fee_bps ||
      c.cashoutFeeBps !== rehearsal.cashout_fee_bps || c.tournamentSecs !== Number(rehearsal.tournament_secs)) {
    throw new Error("Expected devnet rehearsal Config");
  }
  return c;
}

export function botPurchase(state: WalletState, wallet: PublicKey, index: number, now: number) {
  configFor(state);
  if (state.tournament?.n !== 1n || now >= state.tournament.end || state.account?.gemas || state.account?.nextMatch) {
    throw new Error("Use a fresh bot during Tournament 1");
  }
  const amount = BOT_PURCHASES[index] * GEMA;
  if (state.usdc < amount) throw new Error(`Bot ${index} needs ${amount / GEMA} devnet USDC`);
  return [
    ...(state.account ? [] : [createAccountIx(wallet, wallet, false)]),
    ...buyGemasIxs(state, { wallet, payer: wallet, amount, now, payWith: "usdc", maxFeeBps: rehearsal.purchase_fee_bps }),
  ];
}

export function botPair(players: [PublicKey, PublicKey], index: number) {
  const round = rounds[index];
  const game = GAME_IDS[round.game];
  const n = BigInt(index);
  const args = (wallet: PublicKey) => ({ game, entry: round.entry * GEMA, private: round.privateMatch, wallet, payer: wallet, seat: wallet });
  return [
    openMatchIx({ ...args(players[0]), n }),
    joinMatchIx({ ...args(players[1]), opener: accountPda(players[0]), n }),
  ];
}

export function botCashOut(state: WalletState, wallet: PublicKey) {
  const c = configFor(state);
  if (state.usdo < GEMA) throw new Error("Need at least one USDO");
  return cashOutIxs(c, { wallet, payer: wallet, amount: state.usdo, minReceived: state.usdo * BigInt(10_000 - c.cashoutFeeBps) / 10_000n });
}
