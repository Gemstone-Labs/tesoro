import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GAME_IDS } from "../../app/src/lib/chain/games.ts";
import type { PublicKey } from "@solana/web3.js";
import { buyGemasIxs, cashOutIxs, createAccountIx, joinMatchIx, openMatchIx } from "../../app/src/lib/chain/core/ix.ts";
import { accountPda, usdoMintPda } from "../../app/src/lib/chain/core/pdas.ts";
import type { WalletState } from "../../app/src/lib/chain/core/state.ts";
import { GEMA, publicWinTxp, railcarTxp } from "../../app/src/lib/tournament/rules.ts";
import { rehearsal } from "./paid-devnet.ts";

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
  if (!c || !c.usdoMint.equals(usdoMintPda()) || c.purchaseFeeBps !== rehearsal.purchase_fee_bps ||
      c.cashoutFeeBps !== rehearsal.cashout_fee_bps || c.tournamentSecs !== Number(rehearsal.tournament_secs)) {
    throw new Error("Expected devnet rehearsal Config");
  }
  return c;
}

export function botPurchase(state: WalletState, wallet: PublicKey, index: number, now: number, tournament = state.tournament?.n) {
  configFor(state);
  requireOpen(state, tournament, now);
  const amount = BOT_PURCHASES[index] * GEMA;
  // A small balance can be left over from an earlier Tournament.
  if ((state.account?.gemas ?? 0n) >= amount || state.txp > 0n) return [];
  if (state.usdc < amount) throw new Error(`Bot ${index} needs ${amount / GEMA} devnet USDC`);
  return [
    ...(state.account ? [] : [createAccountIx(wallet, wallet, false)]),
    ...buyGemasIxs(state, { wallet, payer: wallet, amount, now, payWith: "usdc", maxFeeBps: rehearsal.purchase_fee_bps }),
  ];
}

export function botPair(players: [PublicKey, PublicKey], index: number, n = BigInt(index)) {
  const round = rounds[index];
  const game = GAME_IDS[round.game];
  const args = (wallet: PublicKey) => ({ game, entry: round.entry * GEMA, private: round.privateMatch, wallet, payer: wallet, seat: wallet });
  return [
    openMatchIx({ ...args(players[0]), n }),
    joinMatchIx({ ...args(players[1]), opener: accountPda(players[0]), n }),
  ];
}

export function botCashOut(state: WalletState, wallet: PublicKey) {
  const c = configFor(state);
  if (!state.usdo) return [];
  if (state.usdo < GEMA) throw new Error("Need at least one USDO");
  return cashOutIxs(c, { wallet, payer: wallet, amount: state.usdo, minReceived: state.usdo * BigInt(10_000 - c.cashoutFeeBps) / 10_000n });
}

export function tournamentNumber(value?: string, latest?: bigint) {
  const n = value === undefined ? latest : /^\d+$/.test(value) ? BigInt(value) : 0n;
  if (!n || n < 1n || n >= 1n << 64n) throw new Error("Expected a positive Tournament number");
  return n;
}

export function requireOpen(state: WalletState, n: bigint | undefined, now: number) {
  const t = state.tournament;
  if (!t || t.n !== n || now < t.start || now >= t.end) throw new Error(`Tournament ${n} is not open`);
}

export const grandClaimPath = (n: bigint, bigPaid: number) =>
  bigPaid & 1 ? null : `/tournament/claim?n=${n}&prize=0`;

/** Keep the first Match number even after the janitor closes its PDA. Share receipts between both CLIs. */
export function botRun(keys: string, wallets: PublicKey[], mint: PublicKey, n: bigint) {
  const id = createHash("sha256").update([mint, ...wallets].join(",")).digest("hex");
  const dir = join(keys, ".paid-runs", id, n.toString());
  mkdirSync(dir, { recursive: true });
  const base = join(dir, "first-match");
  return {
    matchNumber(index: number, next: bigint) {
      if (!existsSync(base)) {
        if (index !== 0) throw new Error("Start with --pair 0 to record the opener counter");
        writeFileSync(base, String(next), { flag: "wx" });
      }
      return BigInt(readFileSync(base, "utf8")) + BigInt(index);
    },
    done: (step: string) => existsSync(join(dir, step)),
    record: (step: string, slot: number) => writeFileSync(join(dir, step), String(slot), { flag: "wx" }),
  };
}
