import { expect, it } from "vitest";
import { entryProblemOf, walletGemas } from "./account";
import { demoWallet } from "./chain/fixture";

it("spends whole Gemas from the Account, independently of token balances", () => {
  const wallet = demoWallet();
  expect(walletGemas(wallet).available).toBe(20);
  expect(entryProblemOf({ wallet }, 20)).toBeNull();
  expect(entryProblemOf({ wallet }, 21)).toBe("insufficient");
  expect(entryProblemOf({ wallet: null }, 1)).toBe("insufficient");
});
