import { Keypair, TransactionMessage, PublicKey } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainMatch } from "./read";

/**
 * The move of a waiting Match into an older one, as the page runs it: before it gives up the Player's place it makes sure the
 * Account's 18+ confirmation is stored. The chain reads are replaced, and `fetch` answers as the app's routes do.
 */
const m = vi.hoisted(() => ({ me: null as unknown, matches: [] as unknown[] }));
const refundMatchIx = vi.hoisted(() => vi.fn(async () => Promise.reject(new Error("refund reached"))));
vi.mock("./client", () => ({ getChain: () => ({ base: {}, refundMatchIx }) }));
vi.mock("./read", async (orig) => ({
  ...(await orig<typeof import("./read")>()),
  fetchAccountState: async () => ({ accountKey: m.me, exists: true }),
  fetchMatch: async (id: string) => (m.matches as ChainMatch[]).find((x) => x.id === id) ?? null,
  listQueueMatchIds: async () => (m.matches as ChainMatch[]).map((x) => x.id),
}));
vi.mock("./demo-client", () => ({ ensureSol: async () => undefined }));
vi.mock("./presence", async (orig) => ({ ...(await orig<object>()), freshLeases: async (ids: string[]) => new Set(ids) }));

const waiting = (id: string, over: Partial<ChainMatch>): ChainMatch => ({ id, game: "holdem", entry: 1, asset: 0, status: "open", seat: null, challenge: false, opponent: null, backing: null, backerSeat: null, deadline: 4e9, openedAt: 1, sides: [{ player: "ana", funder: "ana", shareBps: 0 }, null], ...over }) as ChainMatch;
let signatures: number;
let now: number;
const ben = (decline = false) => ({
  publicKey: Keypair.generate().publicKey,
  signMessage: async () => {
    signatures++;
    if (decline) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
    return new Uint8Array(64);
  },
}) as never;
const age = (answer: () => Response) => vi.stubGlobal("fetch", async (url: string) => (url === "/api/age" ? answer() : new Response("{}", { status: 500 })));
const says = (confirmed: boolean) => () => new Response(JSON.stringify({ confirmed }));

let flow: typeof import("./match-flow");
let mine: ChainMatch;
beforeEach(async () => {
  vi.resetModules();
  signatures = 0;
  now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  m.me = Keypair.generate().publicKey;
  mine = waiting("ben-1", { seat: 0, openedAt: 2, sides: [{ player: "ben", funder: "ben", shareBps: 0 }, null] });
  m.matches = [waiting("ana-1", {}), mine];
  refundMatchIx.mockClear();
  flow = await import("./match-flow");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const move = (signer: never) => flow.mergeIntoOlderMatch(signer, async () => null, mine);

describe("a waiting Player and an older Match", () => {
  it("a stored confirmation: the move goes on to the refund", async () => {
    age(says(true));
    await expect(move(ben())).rejects.toThrow("refund reached");
  });
  it("no confirmation, or a wallet that declined to ask: the Player keeps their place and is not asked again for this Match", async () => {
    for (const [answer, decline] of [[says(false), false], [says(true), true]] as const) {
      mine = { ...mine, id: `ben-${decline}` };
      signatures = 0;
      age(answer);
      const signer = ben(decline);
      for (let i = 0; i < 5; i++) {
        expect(await move(signer)).toEqual({ moved: false });
        now += 60_001;
      }
      expect(signatures).toBe(1);
    }
    expect(refundMatchIx).not.toHaveBeenCalled();
  });
  it("a confirmation that cannot be read: the Player keeps their place, and it is read again a minute later, not every few seconds", async () => {
    age(() => new Response("{}", { status: 500 }));
    const signer = ben();
    for (let i = 0; i < 9; i++) {
      expect(await move(signer)).toEqual({ moved: false });
      now += 6_000;
    }
    expect(signatures).toBe(1);
    age(says(true));
    now += 6_001;
    await expect(move(signer)).rejects.toThrow("refund reached");
  });
  it("a Player who just entered on this page through the sponsor is not asked for a signature: the server checked them then", async () => {
    const relayer = Keypair.generate().publicKey;
    const message = Buffer.from(new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: [] }).compileToV0Message().serialize()).toString("base64");
    const answers: Record<string, unknown> = { "/api/sponsor/entries": { closed: false }, "/api/sponsor": { relayer: relayer.toBase58(), paused: false }, "/api/sponsor/build": { message, meta: "{}", mac: "mac" }, "/api/sponsor/submit": { signature: "sig" } };
    vi.stubGlobal("fetch", async (url: string) => (answers[url] ? new Response(JSON.stringify(answers[url])) : new Response("{}", { status: 500 })));
    const signer = { ...(ben() as object), signSerialized: async (b: Uint8Array) => b } as never;
    await (await import("./entry")).sendEntryTx(signer, async () => null, async () => []);
    signatures = 0;
    await expect(move({ ...(signer as object), signSerialized: undefined } as never)).rejects.toThrow("refund reached");
    expect(signatures).toBe(0);
  });
});
