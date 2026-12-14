/**
 * Ticket 19: the largest Railcar finalize (a full car of 100 seats, ten seat pages, three placed Players credited in two
 * Tournaments) settles without a Player paying. The page's finish goes through the sponsor, which compiles one v0 packet with
 * its lookup table (sponsor-lookup-table-plan.mjs); the keeper's sweep pays itself with the same table. When the Tournament
 * opens a finalize needs do not fit with it, the sweep sends them first, and the page leaves them to the keeper's Tournament
 * run (the sponsor pays for an open only in front of what needs it) and finalizes on a later poll.
 */
import { BN } from "@coral-xyz/anchor";
import { AddressLookupTableAccount, Keypair, PublicKey, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { encodeWith } from "../../lib/chain/core/idl-fixture";
import { CORE_ID, matchPda, configPda, tournamentPda, txpRecordPda, usdoMintPda } from "../../lib/chain/core/pdas";
import { MAX_SEAT_PAGES, carFieldAt, carLen } from "../../lib/chain/many-seat";
import { fits, type Info, type Reader } from "../../lib/chain/tx-fit";
import { MAX_TX_BYTES, checkedV0, instructionName } from "../../lib/chain/tx-size";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import { planTransaction } from "@/server/sponsor/rules";
import { sponsoredInstructions } from "@/server/sponsor/service";
import { sponsorTableAddresses } from "../../../scripts/sponsor-lookup-table-plan.mjs";
import { BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import railcarIdl from "../../lib/chain/idl/railcar.json";
import { RAILCAR_PROGRAM_ID, carPda, configPda as railcarConfigPda, decodeTable, tablePda, type TableView } from "./chain";
import { finishRide, type FinishStep } from "./finish";
import { finishCar, type SweepSend } from "./sweep";

const key = () => Keypair.generate().publicKey;
const relayer = Keypair.generate().publicKey;
const keeper = Keypair.generate().publicKey;
const blockhash = key().toBase58();
const addresses = sponsorTableAddresses({ operator: key(), relayer, railcarTables: 2 });
const table = new AddressLookupTableAccount({ key: key(), state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses } });

const HOUR = 3600;
const NOW = 1_800_000_000;
// As finalize-size.test.ts: `latest` is Config's latest Tournament, the car left in Tournament 1 with `grace`, `elapsed` since its end.
const cases = [
  { label: "running", opens: 0, latest: 1, grace: HOUR, elapsed: -HOUR },
  { label: "grace boundary", opens: 1, latest: 1, grace: HOUR, elapsed: HOUR - 60 },
  { label: "one missed", opens: 1, latest: 1, grace: HOUR, elapsed: HOUR + 600 },
  { label: "three missed", opens: 3, latest: 1, grace: HOUR, elapsed: 3 * HOUR + 600 },
  { label: "three missed at the grace boundary", opens: 3, latest: 2, grace: 4.5 * HOUR, elapsed: 4.5 * HOUR - 60 },
];
// Three placed Players on distinct shards.
const placed = [1, 32, 64].map((b) => new PublicKey(new Uint8Array(32).fill(b)));

// `shift` moves every Tournament number: what stays the same across worlds with another car, Players and shift is shared by every car.
async function world(shape: (typeof cases)[number], pages: number, { carNo = 41n, players = placed, shift = 0 } = {}) {
  const end = NOW - shape.elapsed;
  const tournament = (n: number, grace: number) => encodeWith("Tournament", { n: new BN(n + shift), end: new BN(end + (n - 1) * HOUR), rules: { seal_grace_secs: new BN(grace) } });
  const config = (n: number) => encodeWith("Config", { usdo_mint: usdoMintPda(), latest_tournament: new BN(n + shift), settings: { tournament_secs: new BN(HOUR), seal_grace_secs: new BN(HOUR) } });
  const opener = key();
  const match = matchPda(opener, 0n);
  const core = Buffer.alloc(carLen());
  opener.toBuffer().copy(core, carFieldAt("opener"));
  Buffer.from(coreIdl.accounts.find((a) => a.name === "ManySeatMatch")!.discriminator).copy(core, 0);
  core[carFieldAt("stage")] = 1; // departed
  core[carFieldAt("pages")] = pages;
  core.writeBigUInt64LE(BigInt(1 + shift), carFieldAt("tournament"));
  core.writeBigInt64LE(BigInt(NOW + HOUR * 100), carFieldAt("refund_after"));
  const seats = Array.from({ length: 100 }, (_, i) => players[i % 3]);
  const tableBytes = encodeTable(carNo, match, seats);
  const accounts = new Map<string, Buffer>([
    [match.toBase58(), core],
    [carPda(carNo).toBase58(), await encodeRailcarCar(carNo, match)],
    [railcarConfigPda().toBase58(), await railcar.encode("RailcarConfig", { bump: 255, operator: key(), tables: 2, next_car: new BN(100), boarding_match: PublicKey.default })],
    [tablePda(Number(carNo % 2n)).toBase58(), tableBytes],
    [configPda().toBase58(), await config(shape.latest)],
    [tournamentPda(BigInt(1 + shift)).toBase58(), await tournament(1, shape.grace)],
    [tournamentPda(BigInt(2 + shift)).toBase58(), await tournament(2, HOUR)],
  ]);
  const owners = new Map([carPda(carNo), railcarConfigPda(), tablePda(Number(carNo % 2n))].map((k) => [k.toBase58(), RAILCAR_PROGRAM_ID]));
  const read: Reader = { many: async (keys) => keys.map((k) => (accounts.has(k.toBase58()) ? ({ data: accounts.get(k.toBase58())!, owner: owners.get(k.toBase58()) ?? CORE_ID, lamports: 1, executable: false } as Info) : null)) };
  const openTo = async (n: number) => {
    accounts.set(configPda().toBase58(), await config(n));
    accounts.set(tournamentPda(BigInt(n + shift)).toBase58(), await tournament(n, HOUR));
  };
  const committed: TableView = decodeTable(tableBytes);
  // finalize closes core's car and Railcar's Car
  return { read, match, carNo, committed, openTo, closed: () => [match, carPda(carNo)].forEach((k) => accounts.delete(k.toBase58())) };
}

const railcar = new BorshAccountsCoder(railcarIdl as unknown as Idl);
const zeros = (n: number) => new Array(n).fill(0);
const le = (n: bigint | number, len: number) => Array.from({ length: len }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));

/** Railcar's `Car` account, revealed. */
const encodeRailcarCar = (carNo: bigint, match: PublicKey) => railcar.encode("Car", { bump: 255, car_no: new BN(carNo.toString()), tesoro_match: match, table: Number(carNo % 2n), tables: 2, opened_at: new BN(1), payer: key(), revealed: true });

/** The car's Table as base holds it after the ride's commit: over, placed, seats 0-2 last off. */
function encodeTable(carNo: bigint, match: PublicKey, accounts: PublicKey[]): Buffer {
  const layout = (railcar as unknown as { accountLayouts: Map<string, { layout: { encode(v: unknown, b: Buffer): number } }> }).accountLayouts.get("Table")!.layout;
  const seat = (i: number) => ({ seat: i, order: 0, flags: 0, reserved0: 0, jump_ms: zeros(4), refund: zeros(8), account: Array.from(accounts[i].toBytes()), signer: zeros(32), brake_at: zeros(4), reserved: zeros(4) });
  const body = Buffer.alloc(16_384);
  const len = layout.encode(
    {
      version: 1, bump: 255, index: le(carNo % 2n, 2), phase: 3, outcome: 1, reason: 1, tell: 0, screws: 0, seated: 100, aboard: 0, jumps: 3, places: [0, 1, 2],
      vault_ready: 1, dirty: 0, req_pending: 0, req_count: 1, commit_tries: 0, rules: 3, reserved0: zeros(3), car_no: le(carNo, 8), next_car: le(carNo + 2n, 8),
      car: Array.from(carPda(carNo).toBytes()), tesoro_match: Array.from(match.toBytes()), entry: le(1_000_000, 8), vrf_nonce: zeros(8), req_nonce: zeros(8), req_slot: zeros(8),
      started_slot: zeros(8), ride_slot: zeros(8), ride_ts: zeros(8), over_ms: zeros(4), over_at: zeros(8), commit_at: zeros(8), reveal_draw: zeros(32), revealed: 1,
      brakes_bound: 0, reserved: zeros(78), pace_slot: zeros(8), pace_ts: zeros(8), seats: Array.from({ length: 100 }, (_, i) => seat(i)),
    },
    body,
  );
  return Buffer.concat([Buffer.from(railcar.accountDiscriminator("Table")), body.subarray(0, len)]);
}

/** Runs the finish as `caller` and records what it sends; a sent open moves the latest Tournament on, a finalize settles. */
async function finish(w: Awaited<ReturnType<typeof world>>, caller: PublicKey, o: { opensAlone?: boolean; latestAfterOpen?: number } = {}) {
  const sent: { step: FinishStep; ixs: TransactionInstruction[] }[] = [];
  const result = await finishRide({
    read: w.read,
    caller,
    carNo: w.carNo,
    match: w.match,
    committed: async () => w.committed,
    fitsTx: (ixs) => fits(caller, ixs, { units: 1_000_000, tables: [table] }),
    opensAlone: o.opensAlone,
    send: async (ixs, step) => {
      sent.push({ step, ixs });
      if (step === "open" && o.latestAfterOpen !== undefined) await w.openTo(o.latestAfterOpen);
      if (step === "finalize") w.closed();
    },
    now: NOW,
  });
  return { result, sent };
}

/** The bytes the sponsor sends for `ixs`: its own plan and compile, with the table, signed by the relayer only. */
function sponsoredBytes(ixs: TransactionInstruction[]): number {
  const plan = planTransaction(ixs, { relayer, player: key(), isGame: () => true });
  const tx = new VersionedTransaction(checkedV0(relayer, blockhash, sponsoredInstructions({ cu: plan.cu, ixs, assignment: null }), [table]));
  expect(tx.message.header.numRequiredSignatures).toBe(1);
  return tx.serialize().length;
}

const finalizeCredits = (ixs: TransactionInstruction[], n: bigint) => placed.every((p) => ixs.at(-1)!.keys.some((k) => k.pubkey.equals(txpRecordPda(n, p))));

describe.each([1, MAX_SEAT_PAGES])("a Railcar car of %i seat pages", (pages) => {
  it.each(cases)("the page finalizes it through the sponsor, $label", async (shape) => {
    const w = await world(shape, pages);
    let run = await finish(w, relayer);
    if (run.result.waiting === "tournament") {
      // The opens do not fit with this finalize: the page sent nothing, and the keeper's Tournament run opens them.
      expect(run.sent).toEqual([]);
      await w.openTo(shape.latest + shape.opens);
      run = await finish(w, relayer);
    }
    expect(run.result.done).toBe(true);
    expect(run.sent.map((s) => s.step)).toEqual(["finalize"]);
    const ixs = run.sent[0].ixs;
    expect(finalizeCredits(ixs, BigInt(shape.latest + shape.opens))).toBe(true);
    expect(sponsoredBytes(ixs)).toBeLessThanOrEqual(MAX_TX_BYTES);
  });

  it.each(cases)("the keeper's sweep finalizes it, opening the Tournaments first when they do not fit together, $label", async (shape) => {
    const w = await world(shape, pages);
    const { result, sent } = await finish(w, keeper, { opensAlone: true, latestAfterOpen: shape.latest + shape.opens });
    expect(result.done).toBe(true);
    for (const s of sent) expect(fits(keeper, s.ixs, { units: 400_000, tables: [table] })).toBe(true);
    const names = sent.flatMap((s) => s.ixs.map(instructionName));
    expect(names).toEqual([...Array(shape.opens).fill("tesoro_core.open_tournament"), "railcar.finalize"]);
    expect(finalizeCredits(sent.at(-1)!.ixs, BigInt(shape.latest + shape.opens))).toBe(true);
  });
});

// Each address the plan lacks costs the packet about 31 B: a Railcar or core account finalize adds later must reach the table.
it("every account a full car's finalize shares with other cars is in the sponsor table", async () => {
  const shape = cases[1];
  const keysOf = async (o: { carNo: bigint; players: PublicKey[]; shift: number }) => {
    const w = await world(shape, MAX_SEAT_PAGES, o);
    await w.openTo(shape.latest + shape.opens);
    const { sent } = await finish(w, relayer);
    const ixs = sent[0].ixs;
    const invoked = new Set(ixs.map((i) => i.programId.toBase58()));
    return new Set(ixs.flatMap((i) => i.keys).filter((k) => !k.isSigner && !invoked.has(k.pubkey.toBase58())).map((k) => k.pubkey.toBase58()));
  };
  const one = await keysOf({ carNo: 41n, players: placed, shift: 0 });
  const other = await keysOf({ carNo: 42n, players: [key(), key(), key()], shift: 40 });
  const shared = [...one].filter((k) => other.has(k));
  expect(shared.length).toBeGreaterThan(5);
  expect(shared.filter((k) => !addresses.some((a) => a.toBase58() === k))).toEqual([]);
});

describe("a full car's finalize with Tournaments to open", () => {
  const shape = cases.at(-1)!;

  it("does not fit one packet with the opens, so the page waits and pays for nothing", async () => {
    const { result, sent } = await finish(await world(shape, MAX_SEAT_PAGES), relayer);
    expect(result).toMatchObject({ done: false, waiting: "tournament" });
    expect(sent).toEqual([]);
  });

  it("the sweep sends the opens once, then waits while the network still shows the old latest Tournament", async () => {
    const { result, sent } = await finish(await world(shape, MAX_SEAT_PAGES), keeper, { opensAlone: true });
    expect(sent.map((s) => s.step)).toEqual(["open"]);
    expect(result).toMatchObject({ done: false, waiting: "tournament" });
  });
});

describe("the keeper's sweep on a full car with Tournaments to open", () => {
  const shape = cases.at(-1)!;
  const sweep = async (latestAfterOpen?: number) => {
    const w = await world(shape, MAX_SEAT_PAGES);
    const sent: string[] = [];
    const result = await finishCar(
      {
        base: w.read,
        rollup: { many: async (keys) => keys.map(() => null) },
        caller: keeper,
        match: w.match,
        now: NOW,
        fitsTx: (ixs) => fits(keeper, ixs, { units: 400_000, tables: [table] }),
        send: async (x: SweepSend) => {
          sent.push(x.what);
          if (x.what === "open" && latestAfterOpen !== undefined) await w.openTo(latestAfterOpen);
          if (x.what === "finalize") w.closed();
        },
      },
      w.carNo,
    );
    return { result, sent };
  };

  it("opens them, then finalizes", async () => {
    const { result, sent } = await sweep(shape.latest + shape.opens);
    expect(sent).toEqual(["open", "finalize"]);
    expect(result).toEqual({ sent: ["open", "finalize"] });
  });

  it("waits, without calling it stalled, while the network still shows the old latest Tournament", async () => {
    const { result, sent } = await sweep();
    expect(sent).toEqual(["open"]);
    expect(result).toEqual({ wait: expect.stringContaining("Tournament") });
  });
});
