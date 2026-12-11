import { describe, expect, it } from "vitest";
import { weiToCoreUnits } from "./eth-units";
import {
  NETS,
  bridgePeerPda,
  bridgePositionPda,
  BRIDGE_POSITION_LEN,
  corePositionPda,
  ethPositionId,
  ethUnlockEstimateMs,
  initPositionIdAllowed,
  netOfVault,
  parseBridgePosition,
  parseClaim,
  sourceAuthPda,
  vaultTreasuryPda,
  vaultsOn,
  parseEthPositionId,
  projectedEthDebt,
  simRateAt,
  type SimRate,
} from "./eth";

const VAULT = "0x6c836b96464B5D1b55536d5a34D023528eaEe4bD";
const rate: SimRate = { baseRate: 10n ** 18n, baseTime: 1_000n, apyBps: 500n, speedup: 4380n };

describe("position id", () => {
  it("round-trips vault and vault id", () => {
    const pid = ethPositionId(VAULT, 7n);
    expect(pid.length).toBe(32);
    expect(parseEthPositionId(pid)).toEqual({ vault: VAULT.toLowerCase(), id: 7n });
  });
});

describe("SimLST clock", () => {
  it("keeps the exchange rate constant (yield is minted per Position, docs/yield-model.md)", () => {
    expect(simRateAt(rate)).toBe(rate.baseRate);
    expect(simRateAt(rate)).toBe(rate.baseRate);
  });

  it("estimates a fresh 1-month Advance at 10 minutes, whatever the Principal", () => {
    for (const principal of [10n ** 18n, 4n * 10n ** 18n]) {
      // Advance = principal * 5% / 12 (the whole yield); one Gema = a fixed share of it
      const units = weiToCoreUnits((principal * 500n) / (10_000n * 12n)); // core holds 9-decimal units
      const source = { issued: 1000n, returned: 0n, redeemed: 0n, yieldUnits: 0n, unitNum: units, unitDen: 1000n };
      const position = { heldShares: principal, principalUnderlying: principal, paidUnderlying: 0n, accrued: 0n };
      const at = ethUnlockEstimateMs({ source, position, rate, nowMs: 0 })!;
      expect(at / 60_000).toBeGreaterThanOrEqual(9.999); // the unit floor loses under a gwei
      expect(at / 60_000).toBeLessThan(10.01);
    }
  });

  it("is done when the accrued yield already covers the Debt", () => {
    const source = { issued: 1000n, returned: 0n, redeemed: 0n, yieldUnits: 0n, unitNum: 10n ** 15n, unitDen: 1n };
    const position = { heldShares: 10n ** 18n, principalUnderlying: 10n ** 18n, paidUnderlying: 0n, accrued: 10n ** 30n };
    expect(ethUnlockEstimateMs({ source, position, rate, nowMs: 5 })).toBe(5);
  });

  it("projects the Debt a report would leave", () => {
    const source = { issued: 1000n, returned: 0n, redeemed: 0n, yieldUnits: 0n, unitNum: 100n, unitDen: 1n };
    expect(projectedEthDebt(source, 25_000n * 10n ** 9n)).toBe(750n);
    expect(projectedEthDebt(source, 10n ** 21n)).toBe(0n);
  });
});

describe("init-position ids (OC-08)", () => {
  it("allows opened Positions and the next three ids only", () => {
    expect(initPositionIdAllowed(1n, 41n)).toBe(true);
    expect(initPositionIdAllowed(41n, 41n)).toBe(true);
    expect(initPositionIdAllowed(44n, 41n)).toBe(true);
    expect(initPositionIdAllowed(45n, 41n)).toBe(false);
    expect(initPositionIdAllowed((1n << 63n) - 1n, 41n)).toBe(false);
    expect(initPositionIdAllowed(0n, 41n)).toBe(false);
    expect(initPositionIdAllowed(1n, 0n)).toBe(true);
  });
});

describe("HyperEVM vault (smoke Position 1, devnet)", () => {
  const HYPE_VAULT = "0x23B17A4c55867406E7CD5602c664E1447400c4a3";

  it("is listed on its own network and told apart from the Hoodi vault", () => {
    expect(vaultsOn("hyperevm").map((v) => v.symbol)).toEqual(["simHYPE"]);
    expect(vaultsOn("hoodi").map((v) => v.symbol)).toEqual(["simETH"]);
    expect([netOfVault(HYPE_VAULT).eid, netOfVault(HYPE_VAULT).chainByte, netOfVault(HYPE_VAULT).native]).toEqual([40362, 2, "HYPE"]);
    expect([netOfVault(VAULT).eid, netOfVault(VAULT).chainByte]).toEqual([40449, 1]);
    expect(netOfVault("0x000000000000000000000000000000000000dEaD")).toBe(NETS.hoodi);
  });

  it("derives the bridge and tesoro_core accounts the smoke test created on devnet", () => {
    const pid = ethPositionId(HYPE_VAULT, 1n);
    expect(bridgePositionPda(pid).toBase58()).toBe("FykBLi3veGVm7pDLwos6JfQ8wXmvs3j5WMTPYm47MwBx");
    expect(corePositionPda(pid).toBase58()).toBe("BHVeYiAZxNzsFj5PrSSTHaCmFZehyKJtwofqEwZFtNZY");
    expect(bridgePeerPda(HYPE_VAULT).equals(bridgePeerPda(VAULT))).toBe(false);
    expect(sourceAuthPda(NETS.hyperevm).equals(sourceAuthPda(NETS.hoodi))).toBe(false);
  });
});

describe("old accounts are absent, not crashes", () => {
  it("reads a BridgePosition only in the 212-byte layout (treasury_balance, instant_paid)", () => {
    const d = Buffer.alloc(BRIDGE_POSITION_LEN);
    d.writeBigUInt64LE(5n, 45);
    d[130] = 1;
    d.writeBigUInt64LE(77n, 172);
    d.writeBigUInt64LE(9n, 188);
    d.writeBigUInt64LE(1_700_000_000n, 204);
    expect(d.length).toBe(212);
    expect(parseBridgePosition(d)).toMatchObject({ lastInSeq: 5n, opened: true, treasuryBalance: 77n, instantPaid: 9n, reportTime: 1_700_000_000n });
    expect(parseBridgePosition(d.subarray(0, 204))).toBeNull();
    expect(parseBridgePosition(d.subarray(0, 172))).toBeNull();
    expect(parseBridgePosition(Buffer.alloc(0))).toBeNull();
  });

  it("reads a Claim only when it is whole", () => {
    const d = Buffer.alloc(136);
    d.writeBigUInt64LE(9n, 112);
    expect(parseClaim(d)).toEqual({ gemasTotal: 0n, unitsTotal: 9n, unitsSent: 0n });
    expect(parseClaim(d.subarray(0, 100))).toBeNull();
  });

  it("derives the bridge's treasury mirror per network and vault", () => {
    const hoodi = vaultTreasuryPda(NETS.hoodi.eid, VAULT);
    expect(vaultTreasuryPda(NETS.hyperevm.eid, VAULT).equals(hoodi)).toBe(false);
    expect(vaultTreasuryPda(NETS.hoodi.eid, VAULT.toLowerCase()).equals(hoodi)).toBe(true);
  });
});

