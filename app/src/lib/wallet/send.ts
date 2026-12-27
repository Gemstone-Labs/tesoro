import type { PublicKey } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { requireStoredAge } from "@/lib/chain/age-client";
import { buyGemasIxs, cashOutIxs, createAccountIx } from "@/lib/chain/core/ix";
import type { CoreConfig, WalletState } from "@/lib/chain/core/state";
import type { GetToken } from "@/lib/chain/demo-client";
import { requirePurchasesOpen } from "@/lib/chain/purchases";
import { sendSponsoredOrOwn } from "@/lib/chain/sponsored-or-own";
import type { BuyPlan, CashOutPlan } from "./plan";
import { topUpForPurchase } from "./test-usdc";

/**
 * Buys Gemas as the plan says: `[create_account if the wallet has none, open_tournament if the latest has ended, buy_gemas]`,
 * sponsored by the relayer when it will, the wallet paying otherwise. On the test network the server first adds the free
 * test USDC the wallet is short (`plan.freeUsdc`). Returns the signature. Throws `AgeRequiredError` when the Account's 18+
 * confirmation is not stored, whoever pays the fee. `warned`: see `sendAfterLast`.
 *
 * Nothing is prepared unless the app's server says Gemas are on sale, and what the wallet pays for asks again once it is
 * signed, since no server sees it leave: `PurchasesClosedError` means that nothing was sent.
 */
export async function buyGemas(signer: ChainSigner, getToken: GetToken, core: Pick<WalletState, "config" | "tournament" | "account">, plan: BuyPlan, now = Math.floor(Date.now() / 1000), warned?: string): Promise<string> {
  if (plan.problem || !plan.quote) throw new Error(plan.problem?.kind === "short" ? `Not enough ${plan.problem.coin} for that.` : "That purchase can't be made yet.");
  const wallet = signer.publicKey;
  await requirePurchasesOpen();
  if (plan.freeUsdc > 0n) await topUpForPurchase(wallet, plan.quote.amount);
  const build = async (payer: PublicKey, sponsored: boolean) => [
    ...(core.account ? [] : [createAccountIx(wallet, payer, sponsored)]),
    ...buyGemasIxs(core, { wallet, payer, amount: plan.quote!.amount, payWith: plan.payWith, maxFeeBps: plan.maxFeeBps, now }),
  ];
  return sendSponsoredOrOwn(signer, getToken, build, { beforeOwn: () => requireStoredAge(signer, getToken), beforeOwnSend: requirePurchasesOpen, paid: { move: "purchase", amount: plan.quote.amount, warned } });
}

/** Cashes USDO out as the plan says: the wallet's USDC account is made first if missing, `min_received` is what the Player saw. `warned`: see `sendAfterLast`. */
export async function cashOut(signer: ChainSigner, getToken: GetToken, config: CoreConfig, plan: CashOutPlan, warned?: string): Promise<string> {
  if (plan.problem || !plan.quote) throw new Error(plan.problem?.kind === "short" ? "You don't have that much cash." : "You can cash out $1.00 or more.");
  const wallet = signer.publicKey;
  return sendSponsoredOrOwn(signer, getToken, async (payer) => cashOutIxs(config, { wallet, payer, amount: plan.amount, minReceived: plan.minReceived }), { exit: true, paid: { move: "cash-out", amount: plan.quote.received, warned } });
}
