import { BorshInstructionCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, type TransactionInstruction } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import type { CoreConfig, WalletState } from "@/lib/chain/core/state";
import { buyPlan, cashOutPlan } from "./plan";

const sent = vi.hoisted(() => ({ build: null as null | ((payer: unknown, sponsored: boolean) => Promise<unknown[]>) }));
vi.mock("@/lib/chain/sponsored-or-own", () => ({
  sendSponsoredOrOwn: async (_s: unknown, _t: unknown, build: (payer: unknown, sponsored: boolean) => Promise<unknown[]>) => {
    sent.build = build;
    return "sig";
  },
}));

const topUps = vi.hoisted(() => ({ calls: [] as [string, bigint][] }));
vi.mock("./test-usdc", () => ({
  topUpForPurchase: async (w: { toBase58(): string }, need: bigint) => {
    topUps.calls.push([w.toBase58(), need]);
  },
}));

const sale = vi.hoisted(() => ({ asked: 0 }));
vi.mock("@/lib/chain/purchases", () => ({ requirePurchasesOpen: async () => void sale.asked++ }));

import { buyGemas, cashOut } from "./send";

const coder = new BorshInstructionCoder(coreIdl as unknown as Idl);
const decode = (ix: TransactionInstruction) => coder.decode(Buffer.from(ix.data)) as { name: string; data: { amount: { toString(): string }; max_fee_bps: number; pay_with: object; min_received: { toString(): string } } };
const k = () => Keypair.generate().publicKey;
const M = 1_000_000n;
const END = 1_800_000_000;
const config: CoreConfig = { usdcMint: k(), usdoMint: k(), reserve: k(), feeAccount: k(), purchaseFeeBps: 1_500, cashoutFeeBps: 500, tournamentSecs: 604_800, sealGraceSecs: 3_600, latestTournament: 7n };
const wallet = k();
const signer = { publicKey: wallet } as never;
const state = (over: Partial<WalletState> = {}): WalletState => ({
  config,
  tournament: { n: 7n, start: END - 604_800, end: END, sealGraceSecs: 3_600, pool: 0n },
  account: { gemas: 0n, nextMatch: 0n, openMatches: 0 },
  txp: 0n,
  usdo: 0n,
  usdc: 100n * M,
  away: { breakUntil: 0, selfExclusionUntil: 0 },
  ...over,
});
beforeEach(() => {
  sent.build = null;
  topUps.calls = [];
});

describe("buyGemas", () => {
  it("signs the amount in base units and the fee the Player saw as the maximum", async () => {
    const s = state();
    await buyGemas(signer, async () => null, s, buyPlan(config, s, { gemas: 10n, payWith: "usdc" }), END - 60);
    const ixs = (await sent.build!(wallet, false)) as TransactionInstruction[];
    expect(ixs.map((i) => decode(i).name)).toEqual(["buy_gemas"]);
    const { data } = decode(ixs[0]);
    expect([data.amount.toString(), data.max_fee_bps, Object.keys(data.pay_with)[0]]).toEqual(["10000000", 1_500, "Usdc"]);
  });

  it("creates the Account first for a wallet that has none, and opens the next Tournament when the latest has ended", async () => {
    const s = state({ account: null });
    await buyGemas(signer, async () => null, s, buyPlan(config, s, { gemas: 5n, payWith: "usdc" }), END + 1);
    const ixs = (await sent.build!(wallet, false)) as TransactionInstruction[];
    expect(ixs.map((i) => decode(i).name)).toEqual(["create_account", "open_tournament", "buy_gemas"]);
  });

  it("asks for free test USDC up to the price before sending, only when the plan says the wallet is short", async () => {
    const short = state({ usdc: 4n * M });
    await buyGemas(signer, async () => null, short, buyPlan(config, short, { gemas: 10n, payWith: "usdc", freeUsdc: true }), END - 60);
    expect(topUps.calls).toEqual([[wallet.toBase58(), 10n * M]]);
    expect(sent.build).not.toBeNull();
    topUps.calls = [];
    const s = state();
    await buyGemas(signer, async () => null, s, buyPlan(config, s, { gemas: 10n, payWith: "usdc", freeUsdc: true }), END - 60);
    expect(topUps.calls).toEqual([]);
  });

  it("refuses a purchase the plan says cannot be made", async () => {
    const s = state({ usdc: 1n * M });
    await expect(buyGemas(signer, async () => null, s, buyPlan(config, s, { gemas: 10n, payWith: "usdc" }))).rejects.toThrow(/not enough/i);
    expect(sent.build).toBeNull();
  });
});

describe("cashOut", () => {
  it("signs the USDO amount and the USDC the Player saw as the minimum", async () => {
    await cashOut(signer, async () => null, config, cashOutPlan(config, 100n * M, 100n * M));
    const ixs = (await sent.build!(wallet, false)) as TransactionInstruction[];
    const { name, data } = decode(ixs[1]);
    expect([name, data.amount.toString(), data.min_received.toString()]).toEqual(["cash_out", "100000000", "95000000"]);
  });

  it("refuses under $1.00", async () => {
    await expect(cashOut(signer, async () => null, config, cashOutPlan(config, 10n, 10n))).rejects.toThrow(/\$1\.00 or more/);
  });
});
