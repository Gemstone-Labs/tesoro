import { Keypair, PublicKey, SystemProgram, type Transaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BurstSubmitter } from "@/games/block-puzzle/burst-submitter";
import { jumpIx } from "@/games/railcar/chain";
import { sendJump } from "@/games/railcar/flow";
import { getBurst, getChain, getHoldem, getTradingDuel, getVanguard } from "./client";

/** The clients a page really uses (`client.ts`), over a rollup whose first send never leaves the phone. */
const p = Keypair.generate();
const signer = { publicKey: p.publicKey, signTransaction: async <T extends Transaction>(tx: T) => (tx.sign(p), tx) };
const ix = SystemProgram.transfer({ fromPubkey: p.publicKey, toPubkey: PublicKey.default, lamports: 1 });
let sends: number[];
let looks: number[];
/** `lostAfter`: how long the phone takes to say that the first send failed, ms. */
let lostAfter: number;
let start: number;
const conn = {
  getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58() }),
  sendRawTransaction: async () => {
    sends.push(Date.now() - start);
    if (sends.length > 1) return "landed";
    if (lostAfter) await new Promise((r) => setTimeout(r, lostAfter));
    throw new TypeError("Failed to fetch");
  },
  getSignatureStatuses: async ([sig]: string[]) => {
    looks.push(Date.now() - start);
    return { value: [sig === "landed" ? { err: null } : null] };
  },
};
interface Sender {
  sendTee(step: string, ixs: unknown[], signer: unknown): Promise<string>;
}
/** A Game's own way to its rollup sender, below the instruction it builds. */
const over = (client: object) => Object.assign(client, { teeConnection: async () => conn }) as unknown as Sender;

beforeEach(() => {
  vi.useFakeTimers();
  [sends, looks, lostAfter, start] = [[], [], 0, Date.now()];
});
afterEach(() => void vi.useRealTimers());

/** How long a press holds its button, ms. */
async function held(press: () => Promise<unknown>): Promise<number> {
  const from = Date.now();
  const p = press().then(() => Date.now() - from, () => Date.now() - from);
  await vi.advanceTimersByTimeAsync(40_000);
  return p;
}

describe("a press that never left the phone", () => {
  const jump = () => {
    const chain = Object.assign(getChain(), { tee: async () => conn as never });
    const table = { carNo: 1n, phase: "riding", seats: [{ account: p.publicKey, tableSeat: 0 }] };
    return sendJump({
      carNo: 1n, me: p.publicKey, held: () => table as never, read: async () => table as never, heldHash: () => Keypair.generate().publicKey.toBase58(), fetchHash: async () => "",
      send: (seat: number, hash: string) => chain.sendTee(signer as never, [jumpIx(p.publicKey, 0, 1n, seat)], hash), sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)), now: Date.now,
    } as never);
  };
  it.each([
    ["Railcar's Jump", jump],
    ["a Block Burst move", () => over(getBurst()).sendTee("play", [ix], signer)],
    ["a Trading Duel pick", () => over(getTradingDuel()).sendTee("set_pick", [ix], signer)],
  ])("%s can be repeated at once, and nothing is looked up", async (_, press) => {
    expect(await held(press)).toBe(0);
    expect(looks).toEqual([]);
    await held(press);
    expect(sends).toHaveLength(2);
  });

  it("Block Burst sends its moves again by itself within a second", async () => {
    let onChain = 0;
    const sub = new BurstSubmitter({ send: () => over(getBurst()).sendTee("play", [ix], signer).then((r) => ((onChain = 3), r)) as never, movesOnChain: async () => onChain, slot: () => 1 });
    for (let i = 0; i < 3; i++) sub.push({} as never);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sends[1]).toBeLessThan(1_000);
    expect(sub.landed).toBe(3);
  });

  it.each([
    ["Hold'em", () => over(getHoldem()).sendTee("act", [ix], signer)],
    ["Vanguard", () => over(getVanguard()).sendTee("move_piece", [ix], signer)],
  ])("%s looks the move up first, and stops once the rollup has said for 3 s that it is not there", async (_, press) => {
    const ms = await held(press);
    expect(looks.length).toBeGreaterThan(5);
    expect(ms).toBeGreaterThanOrEqual(3_000);
    expect(ms).toBeLessThan(3_600);
  });

  it("a Hold'em send that hung for its whole 20 s leaves the Player part of the 30 s turn", async () => {
    lostAfter = 20_000;
    expect(await held(() => over(getHoldem()).sendTee("act", [ix], signer))).toBeLessThan(24_000);
  });
});
