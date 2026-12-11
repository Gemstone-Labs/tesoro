import { Keypair, PublicKey, TransactionMessage, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import nacl from "tweetnacl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { matchAddressOf, matchKeyOf } from "@/lib/chain/match-id";
import { closeCarIx, closeSeatMarkIx, closeSeatPageIx, joinSeatIx } from "@/lib/chain/many-seat";
import { resetEntryTokenState, setIdentityTokenGetter, sponsoredSendBuilt } from "@/lib/chain/sponsor-client";
import { SeatKeyManager, memorySeatKeyStore } from "@/lib/seat/seat-key";
import { counted, countingFor, resetWalletSignatures, walletSignatures } from "@/lib/seat/signature-counter";
import { RAILCAR_PROGRAM_ID, checkDepartureIx, finalizeIx, revealRideIx, tickIx } from "./chain";
import { boardingSigner, brakeRoute, finishSender, joinSeatKey, jumpSigner } from "./signers";

const relayer = Keypair.generate().publicKey;
const walletKp = Keypair.generate();
const opener = Keypair.generate().publicKey;
const matchKey = matchKeyOf({ opener: opener.toBase58(), n: 4n });
const car = matchAddressOf(matchKey)!;
const key = () => Keypair.generate().publicKey;

/** The Player's wallet, every signature counted as the app counts them (`__tesoroWalletSignatures`). */
const wallet = (): ChainSigner =>
  counted({
    publicKey: walletKp.publicKey,
    signTransaction: async (t) => t,
    signMessage: async (m: Uint8Array) => nacl.sign.detached(m, walletKp.secretKey),
    signSerialized: async (raw: Uint8Array) => {
      const tx = VersionedTransaction.deserialize(raw);
      tx.sign([walletKp]);
      return tx.serialize();
    },
  } as ChainSigner);

const requests: { url: string; body: Record<string, unknown> }[] = [];
beforeEach(() => {
  requests.length = 0;
  resetWalletSignatures();
  resetEntryTokenState();
  setIdentityTokenGetter(null);
  countingFor(matchKey);
  // The sponsor: builds the message it was asked for, the relayer paying, and sends what comes back.
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body });
    if (url.endsWith("/submit")) return { ok: true, status: 200, json: async () => ({ signature: "sig" }) };
    const intent = JSON.parse(body.intent) as { ixs: { program: string; keys: { pubkey: string; signer: boolean; writable: boolean }[]; data: string }[] };
    const ixs = intent.ixs.map((i) => new TransactionInstruction({ programId: new PublicKey(i.program), keys: i.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.signer, isWritable: k.writable })), data: Buffer.from(i.data, "base64") }));
    const message = new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: ixs }).compileToV0Message();
    return { ok: true, status: 200, json: async () => ({ message: Buffer.from(message.serialize()).toString("base64"), meta: "m", mac: "x" }) };
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The finish of an `n`-seat car as finish.ts sends it: the departure check, the reveal, finalize, every seat mark's close every page's and the car's (Railcar's own `close_car` is the keeper's). */
function finishSteps(n: number): TransactionInstruction[][] {
  const pages = Math.ceil(n / 10);
  const payer = key();
  return [
    [checkDepartureIx(4n, car)],
    [revealRideIx(relayer, { carNo: 4n, table: 0, tesoroMatch: car }, pages)],
    [finalizeIx(relayer, { carNo: 4n, table: 0, tesoroMatch: car, payer }, pages)],
    ...Array.from({ length: n }, () => [closeSeatMarkIx(relayer, car, key(), relayer)]),
    ...Array.from({ length: pages }, (_, p) => [closeSeatPageIx(relayer, car, { index: p, payer: relayer })]),
    [closeCarIx(relayer, { address: car, payer: relayer })],
  ];
}

async function ride(n: number) {
  const w = wallet();
  const seatKey = await new SeatKeyManager({ store: memorySeatKeyStore() }).forMatch(matchKey, walletKp.publicKey);
  // Boarding: the one transaction the wallet signs (the seat key co-signs it once core names seat keys).
  const join = joinSeatIx({ payer: relayer, player: walletKp.publicKey, car, game: RAILCAR_PROGRAM_ID, page: 0, entry: 1_000_000n, seatSigner: joinSeatKey(walletKp.publicKey, seatKey) });
  await sponsoredSendBuilt(boardingSigner(w, seatKey), async () => "jwt", [join, checkDepartureIx(4n, car)], { entry: true });
  const afterBoarding = walletSignatures()[matchKey]?.total ?? 0;
  // The whole finish, with the seat key vouching for every request (the switch as it will be with seat keys ticket 08).
  const send = finishSender(seatKey, async () => "jwt")!;
  const steps = finishSteps(n);
  for (const ixs of steps) await send(ixs);
  const finishRequests = requests.filter((r) => r.url.endsWith("/build")).slice(1);
  return { afterBoarding, total: walletSignatures()[matchKey]?.total ?? 0, steps: steps.length, finishRequests, seatKey };
}

describe("a Railcar ride's wallet signatures (Privy bills each one)", () => {
  it("5 Players: the wallet signs the boarding; the departure check, reveal, finalize and closes need none", async () => {
    const r = await ride(5);
    expect(r.afterBoarding).toBe(1);
    expect(r.steps).toBe(3 + 5 + 1 + 1);
    expect(r.total).toBe(1);
    // Every finish request is the seat key's: it names the key and its Match, and carries no wallet signature.
    expect(r.finishRequests).toHaveLength(r.steps);
    expect(r.finishRequests.every((q) => q.body.signer === r.seatKey.publicKey.toBase58() && q.body.match === car.toBase58())).toBe(true);
  });

  it("100 Players: still the one boarding signature", async () => {
    const r = await ride(100);
    expect(r.steps).toBe(3 + 100 + 10 + 1);
    expect(r.total).toBe(1);
  });

  it("the seat key signs the Jump; the wallet only when there is no seat key", async () => {
    const w = wallet();
    const seatKey = await new SeatKeyManager({ store: memorySeatKeyStore() }).forMatch(matchKey, walletKp.publicKey);
    expect(jumpSigner(w, seatKey)).toBe(seatKey);
    expect(jumpSigner(w, null)).toBe(w);
    expect(jumpSigner(w, seatKey, false)).toBe(w);
    expect(finishSender(null, async () => null)).toBeNull();
  });

  it("a Brake rides the seat key's tick: no wallet prompt", async () => {
    const w = wallet();
    const seatKey = await new SeatKeyManager({ store: memorySeatKeyStore() }).forMatch(matchKey, walletKp.publicKey);
    // the seat names this page's seat key: the Brake is a flag on the next tick that key signs
    const route = brakeRoute(w, seatKey, seatKey.publicKey);
    expect(route).toEqual({ kind: "next-tick", signer: seatKey });
    const tick = tickIx(route!.signer.publicKey, 0, 4n, 2, true);
    expect(tick.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())).toEqual([seatKey.publicKey.toBase58()]);
    expect(walletSignatures()[matchKey]?.total ?? 0).toBe(0);
  });

  it("a seat with no seat key of this page's (boarded without one, or on another device): the wallet Brakes, never a dead button", async () => {
    const w = wallet();
    const seatKey = await new SeatKeyManager({ store: memorySeatKeyStore() }).forMatch(matchKey, walletKp.publicKey);
    // core lets the wallet be its own seat_signer ("the wallet itself when it wants none")
    expect(brakeRoute(w, null, walletKp.publicKey)).toEqual({ kind: "wallet", signer: w });
    expect(brakeRoute(w, seatKey, walletKp.publicKey)).toEqual({ kind: "wallet", signer: w });
    // the seat names another device's key: Railcar's tick still takes the wallet (acts_for: the wallet's own Account)
    expect(brakeRoute(w, seatKey, key())).toEqual({ kind: "wallet", signer: w });
    // signed out: nothing can sign
    expect(brakeRoute(null, null, walletKp.publicKey)).toBeNull();
  });
});
