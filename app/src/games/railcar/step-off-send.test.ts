import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keypairSigner, type ChainSigner } from "@/games/block-puzzle/chain";
import { SponsorError, SponsorSentError } from "@/lib/chain/sponsor-client";
import { sendStepOff, stepOffSettled } from "./step-off-send";

const wallet = keypairSigner(Keypair.generate());
const seatKey = keypairSigner(Keypair.generate());

/** A page's step-off: who each send was signed by and which caller its instruction names. */
function page(o: { sponsorSays?: (signer: ChainSigner) => Error | null } = {}) {
  const sent: { via: "sponsor" | "self"; signer: string; caller: string }[] = [];
  const ixFor = async (caller: PublicKey) => new TransactionInstruction({ programId: PublicKey.default, keys: [{ pubkey: caller, isSigner: true, isWritable: false }], data: Buffer.alloc(0) });
  const record = (via: "sponsor" | "self") => async (signer: ChainSigner, ixs: TransactionInstruction[]) => {
    const e = via === "sponsor" ? (o.sponsorSays?.(signer) ?? null) : null;
    if (e) throw e;
    sent.push({ via, signer: signer.publicKey.toBase58(), caller: ixs.at(-1)!.keys[0].pubkey.toBase58() });
    return "sig";
  };
  return { sent, deps: { build: ixFor, sponsored: record("sponsor"), selfPaid: record("self") } };
}
const name = (s: ChainSigner) => s.publicKey.toBase58();

describe("stepping off", () => {
  it("the seat key the seat names steps off through the sponsor: the wallet signs nothing", async () => {
    const p = page();
    await sendStepOff({ car: "car", wallet, seat: seatKey, seatSigner: seatKey.publicKey, ...p.deps });
    expect(p.sent).toEqual([{ via: "sponsor", signer: name(seatKey), caller: name(seatKey) }]);
  });

  it("no seat key on this device, or a seat that names another key: the wallet steps off, as before", async () => {
    for (const [seat, seatSigner] of [
      [null, wallet.publicKey],
      [seatKey, Keypair.generate().publicKey],
    ] as const) {
      const p = page();
      await sendStepOff({ car: "car", wallet, seat, seatSigner, ...p.deps });
      expect(p.sent).toEqual([{ via: "sponsor", signer: name(wallet), caller: name(wallet) }]);
    }
  });

  it("a sponsor refusal of the seat key falls back to the wallet; a refusal of the wallet's too ends with the wallet paying", async () => {
    const seatRefused = page({ sponsorSays: (s) => (s === seatKey ? new SponsorError("Free transactions are paused.", "sponsor-paused", 503) : null) });
    await sendStepOff({ car: "car", wallet, seat: seatKey, seatSigner: seatKey.publicKey, ...seatRefused.deps });
    expect(seatRefused.sent).toEqual([{ via: "sponsor", signer: name(wallet), caller: name(wallet) }]);
    const allRefused = page({ sponsorSays: () => new SponsorError("Free transactions are paused.", "sponsor-paused", 503) });
    await sendStepOff({ car: "car", wallet, seat: seatKey, seatSigner: seatKey.publicKey, ...allRefused.deps });
    expect(allRefused.sent).toEqual([{ via: "self", signer: name(wallet), caller: name(wallet) }]);
  });

  it("a seat-key step-off nobody confirmed does not keep the Player on the car: the wallet steps off, and the chain takes one", async () => {
    const p = page({ sponsorSays: (s) => (s === seatKey ? new SponsorSentError("not confirmed", { tx: "", meta: "", mac: "" }) : null) });
    await sendStepOff({ car: "car", wallet, seat: seatKey, seatSigner: seatKey.publicKey, ...p.deps });
    expect(p.sent).toEqual([{ via: "sponsor", signer: name(wallet), caller: name(wallet) }]);
  });

  it("an error that is not the sponsor's is not sent again by the wallet", async () => {
    const p = page({ sponsorSays: (s) => (s === seatKey ? new Error("step off failed: Custom 6400") : null) });
    await expect(sendStepOff({ car: "car", wallet, seat: seatKey, seatSigner: seatKey.publicKey, ...p.deps })).rejects.toThrow("6400");
    expect(p.sent).toEqual([]);
  });
});

describe("a step-off whose sponsored copy landed without a reply", () => {
  afterEach(() => vi.unstubAllGlobals());
  const unclear = () => new SponsorSentError("not confirmed", { tx: "copy", meta: "{}", mac: "" });
  const refused = new Error("base tx failed: the seat is empty");
  const stepOff = (car: string) => sendStepOff({ car, wallet, seat: null, seatSigner: wallet.publicKey, ...page({ sponsorSays: unclear }).deps, selfPaid: async () => Promise.reject(refused) });

  it("the wallet's own copy is refused, as the seat is empty: the Player stepped off, and is told no failure", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ outcome: "landed", signature: "first" }));
    expect(await stepOff("landed")).toBe("first");
  });
  it("and one that did not land leaves the refusal as it is", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ outcome: "expired" }));
    await expect(stepOff("expired")).rejects.toBe(refused);
  });
});

describe("boarding again after a step-off whose first copy has no outcome", () => {
  const asked: string[] = [];
  let outcomes: Record<string, string> = {};
  beforeEach(() => {
    vi.useFakeTimers();
    asked.length = 0;
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const { tx } = JSON.parse(init.body) as { tx: string };
      asked.push(tx);
      return Response.json({ outcome: outcomes[tx], signature: "sig", error: "null" });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const copy = (tx: string) => new SponsorSentError("not confirmed", { tx, meta: "{}", mac: "" });
  const stepOff = (car: string, says: (s: ChainSigner) => Error | null) => sendStepOff({ car, wallet, seat: seatKey, seatSigner: seatKey.publicKey, ...page({ sponsorSays: says }).deps });
  const board = async (car: string, who = wallet.publicKey) => {
    const got = stepOffSettled(car, who).then(() => "boards", (e: Error) => e.message);
    await vi.runAllTimersAsync();
    return got;
  };
  const wait = "Your step-off from this car is still finishing. Board again in a minute.";

  it("waits for that copy: landing late, it would take the Player off the seat they just took again", async () => {
    await stepOff("late", (s) => (s === seatKey ? copy("late-seat") : null));
    outcomes = { "late-seat": "unknown" };
    expect(await board("late")).toBe(wait);
    expect([await board("another car"), await board("late", Keypair.generate().publicKey)]).toEqual(["boards", "boards"]);
    outcomes = { "late-seat": "failed" };
    expect(await board("late")).toBe("boards");
    asked.length = 0;
    expect(await board("late")).toBe("boards");
    expect(asked).toEqual([]);
  });
  it("waits for the wallet's sponsored copy too, when the wallet had to pay for a third", async () => {
    await stepOff("both", (s) => copy(s === seatKey ? "both-seat" : "both-wallet"));
    outcomes = { "both-seat": "expired", "both-wallet": "unknown" };
    expect(await board("both")).toBe(wait);
    outcomes["both-wallet"] = "expired";
    expect(await board("both")).toBe("boards");
  });
  it("an ordinary step-off leaves nothing to wait for", async () => {
    await stepOff("plain", () => null);
    expect([await board("plain"), asked]).toEqual(["boards", []]);
  });
});
