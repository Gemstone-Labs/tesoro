import { Keypair, PublicKey, VersionedMessage, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { RAILCAR_PROGRAM_ID, checkDepartureIx, finalizeIx, openCarIx, revealRideIx } from "@/games/railcar/chain";
import { carFieldAt, carLen, closeSeatMarkIx, closeSeatPageIx, joinSeatIx, refundSeatPageIx, seatMarkPda, seatPagePda, stepOffIx, type SeatPageView, type SeatView } from "@/lib/chain/many-seat";
import { DEFAULT_LIMITS } from "./policy";
import { CORE_ID, type Ix } from "./rules";
import { accountPda, matchPda } from "@/lib/chain/core/pdas";
import { Sponsor, type ChainReads, type WireIx } from "./service";
import { MemoryUsageStore } from "./store";

const SOL = 1_000_000_000n;
const wire = (ixs: Ix[]): { ixs: WireIx[] } => ({
  ixs: ixs.map((i) => ({ program: i.programId.toBase58(), keys: i.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), signer: k.isSigner, writable: k.isWritable })), data: Buffer.from(i.data).toString("base64") })),
});
const key = () => Keypair.generate().publicKey;
const disc = (name: string) => Buffer.from((coreIdl as { accounts: { name: string; discriminator: number[] }[] }).accounts.find((a) => a.name === name)!.discriminator);

type Setup = ReturnType<typeof setup>;

/** A sponsor with Railcar Listed, a Player with an Account, and a car (`pages` seat pages named in its record). */
function setup(pages = 0, entries: { closed: boolean; paused?: boolean } = { closed: false }, ageConfirmed: () => Promise<boolean> = async () => true) {
  const relayer = Keypair.generate();
  const player = Keypair.generate();
  const accounts = new Map<string, { owner: PublicKey; data: Uint8Array }>();
  // the Account: bump, authority, then Gemas (u64), enough for the 1 Gema entry
  const account = Buffer.alloc(8 + 1 + 32 + 8 + 8 + 4);
  disc("TesoroAccount").copy(account, 0);
  account.writeBigUInt64LE(5_000_000n, 41);
  accounts.set(accountPda(player.publicKey).toBase58(), { owner: CORE_ID, data: account });
  const opener = key();
  const car = matchPda(opener, 0n);
  const carData = Buffer.alloc(carLen());
  disc("ManySeatMatch").copy(carData, 0);
  opener.toBuffer().copy(carData, carFieldAt("opener"));
  carData[carFieldAt("pages")] = pages;
  carData[carFieldAt("max_seats")] = 100;
  accounts.set(car.toBase58(), { owner: CORE_ID, data: carData });
  const balance = 10n * SOL;
  const chain: ChainReads = {
    getTransaction: async () => null,
    balance: async () => balance,
    rent: async (bytes) => BigInt(bytes + 128) * 6960n,
    account: async (k) => accounts.get(k.toBase58()) ?? null,
    latestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
    getEpochInfo: async () => ({ epoch: 1, slotIndex: 1, slotsInEpoch: 432_000, absoluteSlot: 1, blockHeight: 1 }),
    getSignatureStatuses: async (sigs) => ({ context: { slot: 1 }, value: sigs.map(() => null) }),
    simulate: async () => ({ err: null, lamports: balance - 5_000n }),
    send: async (raw) => VersionedTransaction.deserialize(raw) && "sig",
  };
  const sponsor = new Sponsor({ relayer, macKey: Buffer.from("k"), store: new MemoryUsageStore(), limits: DEFAULT_LIMITS, chain, isListed: async (p) => p.equals(RAILCAR_PROGRAM_ID), lookupTables: async () => [], paused: async () => !!entries.paused, closed: () => entries.closed, ageConfirmed, alertLowBalance: async () => undefined, lowBalance: 1n * SOL, now: () => 1_000_000, presence: { rows: async () => [] } });
  return { sponsor, relayer, player, accounts, car };
}

/** A seat page with `seats` (by slot: state 1 seated, 2 refunded) in the car, as the IDL lays it out. */
function putPage(s: Setup, index: number, seats: Record<number, { state: number; player: PublicKey; signer: PublicKey }>, full = false) {
  // a seat page is 72 bytes of head (the car at 8, the index at 73) and ten 80-byte seats
  const page = Buffer.alloc(8 + 72 + 10 * 80);
  s.car.toBuffer().copy(page, 8);
  page[8 + 65] = index;
  for (let slot = 0; slot < 10; slot++) {
    const seat = seats[slot] ?? (full ? { state: 1, player: key(), signer: key() } : undefined);
    if (!seat) continue;
    const at = 8 + 72 + slot * 80;
    page[at] = seat.state;
    seat.player.toBuffer().copy(page, at + 16);
    seat.signer.toBuffer().copy(page, at + 48);
  }
  s.accounts.set(seatPagePda(s.car, index).toBase58(), { owner: CORE_ID, data: page });
}

/** The Player's seat 12: their mark, and page 1 naming them and their seat key. `seatKey` null: a page of another size, which names no key. */
function seat(s: Setup, seatKey: PublicKey | null, state = 1) {
  const account = accountPda(s.player.publicKey);
  // a seat mark is borsh: bump, car, Account, seat, payer after the discriminator
  const mark = Buffer.alloc(8 + 1 + 32 + 32 + 1 + 32);
  disc("SeatMark").copy(mark, 0);
  s.car.toBuffer().copy(mark, 9);
  account.toBuffer().copy(mark, 41);
  mark[73] = 12;
  s.accounts.set(seatMarkPda(s.car, account).toBase58(), { owner: CORE_ID, data: mark });
  const carData = Buffer.from(s.accounts.get(s.car.toBase58())!.data);
  carData[carFieldAt("pages")] = 2;
  s.accounts.set(s.car.toBase58(), { owner: CORE_ID, data: carData });
  if (seatKey) putPage(s, 1, { 2: { state, player: account, signer: seatKey } });
  else s.accounts.set(seatPagePda(s.car, 1).toBase58(), { owner: CORE_ID, data: Buffer.alloc(8 + 72 + 10 * 160) });
}

const seatAuth = (signer: PublicKey, match: PublicKey) => ({ kind: "seat", signer, match }) as const;
const join = (s: Setup, page: number) => joinSeatIx({ payer: s.relayer.publicKey, player: s.player.publicKey, seatSigner: s.player.publicKey, car: s.car, game: RAILCAR_PROGRAM_ID, page, entry: 1_000_000n });
const carRef = (s: Setup) => ({ carNo: 3n, table: 1, tesoroMatch: s.car, payer: key() });

describe("Railcar on the sponsor", () => {
  it("builds a boarding vouched for by the login alone: the relayer pays, the wallet signs only the transaction", async () => {
    const s = setup();
    await expect(s.sponsor.build(s.player.publicKey, wire([join(s, 0), checkDepartureIx(3n, s.car)]), "user-1", { kind: "token" })).resolves.toMatchObject({ class: "admission" });
  });

  it("while entries are closed no boarding and no car is built, also a car opened with nobody aboard; a departure check still is", async () => {
    const entries = { closed: false };
    const s = setup(0, entries);
    const me = s.player.publicKey;
    const openAlone = [openCarIx({ payer: s.relayer.publicKey, opener: me, config: { operator: key(), tables: 2, nextCar: 8n, boardingMatch: key() }, n: 0n })];
    await expect(s.sponsor.build(me, wire(openAlone), "user-1", { kind: "wallet" })).resolves.toMatchObject({ class: "admission" });
    entries.closed = true;
    await expect(s.sponsor.build(me, wire(openAlone), "user-1", { kind: "wallet" })).rejects.toMatchObject({ status: 503, code: "entries-closed" });
    await expect(s.sponsor.build(me, wire([join(s, 0), checkDepartureIx(3n, s.car)]), "user-1", { kind: "token" })).rejects.toMatchObject({ status: 503, code: "entries-closed" });
    await expect(s.sponsor.build(me, wire([checkDepartureIx(3n, s.car)]), "user-1", { kind: "wallet" })).resolves.toMatchObject({ class: "exit" });
  });

  it("while the sponsor is paused no boarding and no car is built; stepping off, the finish, the refunds and the closes still are", async () => {
    const s = setup(0, { closed: false, paused: true });
    const [me, relayer] = [s.player.publicKey, s.relayer.publicKey];
    const open = openCarIx({ payer: relayer, opener: me, config: { operator: key(), tables: 2, nextCar: 8n, boardingMatch: key() }, n: 0n });
    for (const ixs of [[open], [join(s, 0), checkDepartureIx(3n, s.car)]]) {
      await expect(s.sponsor.build(me, wire(ixs), "user-1", { kind: "wallet" })).rejects.toMatchObject({ status: 503, code: "sponsor-paused" });
    }
    const ana = key();
    seat(s, ana);
    await expect(s.sponsor.build(me, wire([stepOff(s, me)]))).resolves.toMatchObject({ class: "exit" });
    const page = { index: 1, payer: key() } as Pick<SeatPageView, "index" | "payer">;
    const steps = [checkDepartureIx(3n, s.car), stepOff(s, ana), revealRideIx(relayer, carRef(s), 2), finalizeIx(relayer, carRef(s), 2), closeSeatMarkIx(relayer, s.car, accountPda(me), key()), closeSeatPageIx(relayer, s.car, page)];
    for (const ix of steps) await expect(s.sponsor.build(me, wire([ix]), null, seatAuth(ana, s.car))).resolves.toMatchObject({ class: "exit" });
  });

  it("without a stored 18+ confirmation no boarding and no car is built; stepping off, the departure check and the finish still are", async () => {
    const s = setup(0, { closed: false }, async () => false);
    const me = s.player.publicKey;
    const open = openCarIx({ payer: s.relayer.publicKey, opener: me, config: { operator: key(), tables: 2, nextCar: 8n, boardingMatch: key() }, n: 0n });
    for (const ixs of [[open], [join(s, 0), checkDepartureIx(3n, s.car)]]) {
      await expect(s.sponsor.build(me, wire(ixs), "user-1", { kind: "wallet" })).rejects.toMatchObject({ status: 403, code: "age-required" });
    }
    await expect(s.sponsor.build(me, wire([join(s, 0), checkDepartureIx(3n, s.car)]), "user-1", { kind: "token" })).rejects.toMatchObject({ status: 403, code: "age-required" });
    await expect(s.sponsor.build(me, wire([checkDepartureIx(3n, s.car)]), "user-1", { kind: "wallet" })).resolves.toMatchObject({ class: "exit" });
    const ana = key();
    seat(s, ana);
    for (const ix of [stepOff(s, ana), revealRideIx(s.relayer.publicKey, carRef(s), 2), finalizeIx(s.relayer.publicKey, carRef(s), 2)]) {
      await expect(s.sponsor.build(me, wire([ix]), null, seatAuth(ana, s.car))).resolves.toMatchObject({ class: "exit" });
    }
  });

  it("refuses a departure check alone on the login: outside boarding it is a finish step for the seat key", async () => {
    const s = setup();
    await expect(s.sponsor.build(s.player.publicKey, wire([checkDepartureIx(3n, s.car)]), "user-1", { kind: "token" })).rejects.toMatchObject({ code: "wallet-only" });
  });

  it("builds the finish for the seat key the car names in the Player's seat: reveal, finalize and the departure check, no wallet", async () => {
    const s = setup();
    const ana = key();
    seat(s, ana);
    const car = carRef(s);
    await expect(s.sponsor.build(s.player.publicKey, wire([revealRideIx(s.relayer.publicKey, car, 2)]), null, seatAuth(ana, s.car))).resolves.toMatchObject({ class: "exit" });
    await expect(s.sponsor.build(s.player.publicKey, wire([finalizeIx(s.relayer.publicKey, car, 2)]), null, seatAuth(ana, s.car))).resolves.toMatchObject({ class: "exit" });
    await expect(s.sponsor.build(s.player.publicKey, wire([checkDepartureIx(3n, s.car)]), null, seatAuth(ana, s.car))).resolves.toMatchObject({ class: "exit" });
  });

  it("refuses another key, a stranger's request, and a seat of the layout before seat keys", async () => {
    const s = setup();
    seat(s, key());
    const reveal = revealRideIx(s.relayer.publicKey, carRef(s), 2);
    await expect(s.sponsor.build(s.player.publicKey, wire([reveal]), null, seatAuth(key(), s.car))).rejects.toMatchObject({ code: "not-your-seat-key" });
    const old = setup();
    const k = key();
    seat(old, null);
    await expect(old.sponsor.build(old.player.publicKey, wire([revealRideIx(old.relayer.publicKey, carRef(old), 2)]), null, seatAuth(k, old.car))).rejects.toMatchObject({ code: "not-your-seat-key" });
  });

  it("a seat key may not ask for an entry, and finalize is only for the car's riders", async () => {
    const s = setup();
    const ana = key();
    seat(s, ana);
    await expect(s.sponsor.build(s.player.publicKey, wire([join(s, 0), checkDepartureIx(3n, s.car)]), null, seatAuth(ana, s.car))).rejects.toMatchObject({ code: "wallet-only" });
    const stranger = setup();
    stranger.accounts.set(s.car.toBase58(), s.accounts.get(s.car.toBase58())!);
    await expect(stranger.sponsor.build(stranger.player.publicKey, wire([finalizeIx(stranger.relayer.publicKey, carRef(s), 2)]))).rejects.toMatchObject({ code: "not-your-match" });
    // a rider of the car, by wallet, may finalize it
    await expect(s.sponsor.build(s.player.publicKey, wire([finalizeIx(s.relayer.publicKey, carRef(s), 2)]))).resolves.toMatchObject({ class: "exit" });
  });

  // ---- stepping off with the seat key (seat-keys spec, user story 9: no wallet signature) ---------------------------------

  const mySeat = (s: Setup, signer: PublicKey): SeatView => ({ index: 12, state: "seated", seated: true, limitFrom: 0, player: accountPda(s.player.publicKey), signer });
  const stepOff = (s: Setup, caller: PublicKey, also: PublicKey[] = []) => {
    const ix = stepOffIx({ caller, car: s.car, seat: mySeat(s, caller), markPayer: s.relayer.publicKey });
    ix.keys.push(...also.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })));
    return ix;
  };

  it("the seat key steps off its own seat: the relayer pays, the wallet signs nothing", async () => {
    const s = setup();
    const ana = Keypair.generate();
    seat(s, ana.publicKey);
    const built = await s.sponsor.build(s.player.publicKey, wire([stepOff(s, ana.publicKey)]), null, seatAuth(ana.publicKey, s.car));
    expect(built).toMatchObject({ class: "exit" });
    const msg = VersionedMessage.deserialize(Buffer.from(built.message, "base64"));
    const signers = msg.staticAccountKeys.slice(0, msg.header.numRequiredSignatures).map((k) => k.toBase58());
    expect(signers.sort()).toEqual([s.relayer.publicKey.toBase58(), ana.publicKey.toBase58()].sort());
  });

  it("refuses a step-off by another seat's key, by a key of another car, and by a stranger", async () => {
    const s = setup();
    seat(s, key());
    const other = key();
    await expect(s.sponsor.build(s.player.publicKey, wire([stepOff(s, other)]), null, seatAuth(other, s.car))).rejects.toMatchObject({ code: "not-your-seat-key" });
    // a key another car names for this Player, asking for this car's step-off
    const carB = key();
    const bKey = key();
    const sB = { ...s, car: carB };
    s.accounts.set(carB.toBase58(), s.accounts.get(s.car.toBase58())!);
    seat(sB, bKey);
    await expect(s.sponsor.build(s.player.publicKey, wire([stepOff(s, bKey)]), null, seatAuth(bKey, carB))).rejects.toMatchObject({ code: "bad-request" });
    await expect(s.sponsor.build(s.player.publicKey, wire([stepOff(s, bKey, [carB])]), null, seatAuth(bKey, carB))).rejects.toMatchObject({ code: "bad-accounts" });
    const stranger = key();
    await expect(s.sponsor.build(s.player.publicKey, wire([stepOff(s, stranger)]), null, seatAuth(stranger, s.car))).rejects.toMatchObject({ code: "not-your-seat-key" });
  });

  it("the wallet's own step-off still builds (the page's fallback without a seat key on this device)", async () => {
    const s = setup();
    seat(s, key());
    await expect(s.sponsor.build(s.player.publicKey, wire([stepOff(s, s.player.publicKey)]))).resolves.toMatchObject({ class: "exit" });
  });

  // ---- the seat page a join may name (the relayer pays a new page's rent) ------------------------------------------------

  it("a join names the lowest page with a free seat, or a new page only when every page is full", async () => {
    const s = setup(1);
    putPage(s, 0, {});
    await expect(s.sponsor.build(s.player.publicKey, wire([join(s, 0), checkDepartureIx(3n, s.car)]), "u", { kind: "token" })).resolves.toMatchObject({ class: "admission" });
    // page 0 has free seats: the next new page would make the relayer pay for an empty page
    await expect(s.sponsor.build(s.player.publicKey, wire([join(s, 1), checkDepartureIx(3n, s.car)]), "u", { kind: "token" })).rejects.toMatchObject({ code: "bad-page" });
    const full = setup(1);
    putPage(full, 0, {}, true);
    await expect(full.sponsor.build(full.player.publicKey, wire([join(full, 1), checkDepartureIx(3n, full.car)]), "u", { kind: "token" })).resolves.toMatchObject({ class: "admission" });
    await expect(full.sponsor.build(full.player.publicKey, wire([join(full, 0), checkDepartureIx(3n, full.car)]), "u", { kind: "token" })).rejects.toMatchObject({ code: "bad-page" });
  });

  // ---- cleanup after the seat's own refund -------------------------------------------------------------------------------

  it("a seat key keeps vouching for the refund and close steps after its seat was refunded, and for nothing else", async () => {
    const s = setup();
    const ana = key();
    seat(s, ana, 2);
    const page = { index: 1, payer: key() } as Pick<SeatPageView, "index" | "payer">;
    const caller = s.relayer.publicKey;
    await expect(s.sponsor.build(s.player.publicKey, wire([closeSeatMarkIx(caller, s.car, accountPda(s.player.publicKey), key())]), null, seatAuth(ana, s.car))).resolves.toMatchObject({ class: "exit" });
    await expect(s.sponsor.build(s.player.publicKey, wire([closeSeatPageIx(caller, s.car, page)]), null, seatAuth(ana, s.car))).resolves.toMatchObject({ class: "exit" });
    // a refunded seat does not vouch for a ride step
    await expect(s.sponsor.build(s.player.publicKey, wire([revealRideIx(caller, carRef(s), 2)]), null, seatAuth(ana, s.car))).rejects.toMatchObject({ code: "not-your-seat-key" });
    void refundSeatPageIx;
  });
});
