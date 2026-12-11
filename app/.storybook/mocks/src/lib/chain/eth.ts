// Storybook: the Ethereum and HyperEVM market a Position form reads (balances, rate, faucet) is a fixed example; no RPC.
import { type EthMarket, type EthVault, type VaultPosition } from "../../../../../src/lib/chain/eth";
import { screenData } from "../../../../../stories/screens/support/screen";

export * from "../../../../../src/lib/chain/eth";

const E = 10n ** 18n;

export async function fetchEthMarket(vault: EthVault, owner: `0x${string}`): Promise<EthMarket> {
  return {
    address: owner,
    ethBalance: vault.net === "hyperevm" ? E / 20n : E / 5n,
    simEth: 12n * E,
    allowance: 0n,
    quoteOpen: E / 2000n,
    quoteYield: E / 2000n,
    nextPositionId: 9n,
    rate: { baseRate: E, baseTime: 1_790_000_000n, apyBps: 700n, speedup: 4380n },
    apyBps: 700n,
    faucetAmount: 10n * E,
    faucetAvailableAt: 0,
  };
}

export async function fetchVaultPosition(vault: string): Promise<VaultPosition> {
  const paid = screenData().eth?.advance === "paid";
  void vault;
  return {
    owner: "0x4ce2a8b91f0d3e57c1a6d9f2b08e7a3d51c6f9a2",
    principalShares: 2n * E,
    principalUnderlying: 2n * E,
    openRate: E,
    heldShares: 2n * E,
    paidUnderlying: 0n,
    frozenAccrued: 0n,
    openTime: 0n,
    horizonMonths: 3,
    unlocked: false,
    accrued: paid ? 20_000_000_000_000_000n : 6_000_000_000_000_000n,
  };
}
