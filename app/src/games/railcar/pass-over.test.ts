import { expect, it } from "vitest";
import { PublicKey, type Connection } from "@solana/web3.js";
import { accountPda, matchPda } from "../../lib/chain/core/pdas";
import { carPda, decodeTable, openCarIx, tablePda } from "./chain";
import { queueChoice } from "./flow";
import { passedOver21 } from "./pass-over.fixture";
import { rideSweepStep } from "./sweep";
import { readSnapshot } from "./useRailcar";

it.each(["fresh", "remembered", "Car still present"])("offers Board on car 22 after car 21 (%s)", async mode => {
  const f = await passedOver21();
  expect(decodeTable(f.rows.get(String(tablePda(1)))!.data).nextCar).toBe(23n);
  expect(f.rows.has(String(carPda(21)))).toBe(false);
  if (mode === "Car still present") await f.restoreCar();
  const remembered = mode === "remembered" ? { carNo: "21", table: 1, match: String(f.match), matchKey: f.opener + "-0" } : null;
  const tee = async () => ({ getMultipleAccountsInfo: f.many }) as unknown as Connection;
  const s = await readSnapshot(f, tee, accountPda(f.opener), remembered);
  expect(s).toMatchObject({ forgot: !!remembered, car: null, boarding: null, loaded: null });
  const config = s.config!;
  const boarding = s.boarding && { ...s.boarding.loaded, carNo: s.boarding.carNo };
  expect(queueChoice({ config, boarding, now: 100, mine: s.mine })).toEqual({ kind: "open", carNo: 22n, departFirst: null });
  const open = openCarIx({ config, payer: f.opener, opener: f.opener, n: 0n });
  expect(open.keys.map(k => String(k.pubkey))).toEqual(expect.arrayContaining([f.match, carPda(22), matchPda(accountPda(f.opener), 0n)].map(String)));
});

it("the sweep leaves the orphaned Match alone", async () => {
  const f = await passedOver21();
  const result = await rideSweepStep({
    base: f, rollup: f, match: f.match, caller: f.opener, now: 100, fitsTx: () => true,
    send: async () => { throw Error("unexpected send"); },
  });
  expect(result).toEqual({ sent: [] });
});

it("does not mistake a foreign-owned malformed Match for a passed-over car", async () => {
  const f = await passedOver21();
  await f.restoreCar();
  f.rows.get(String(f.match))!.owner = PublicKey.default;
  await expect(readSnapshot(f, async () => null, null, null)).rejects.toThrow(/240 bytes/);
});
