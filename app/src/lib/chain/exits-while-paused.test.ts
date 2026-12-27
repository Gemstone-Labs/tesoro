import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * No pause may keep a Player's money in (ticket 65). While free transactions are paused the server still pays for exits, so
 * every page path that is one asks it first. Ana holds no SOL: a page that skips the server leaves her stuck. Each path runs
 * on its real send code, with the real sponsor client; only the network and the chain sender are replaced.
 */
const relayer = Keypair.generate().publicKey;
const { sendBase, ensureSol, seatOf, payers } = vi.hoisted(() => ({ sendBase: vi.fn(async () => "own"), ensureSol: vi.fn(async () => undefined), seatOf: { key: null as unknown }, payers: [] as string[] }));
const ix = (payer?: PublicKey) => (payer && payers.push(payer.toBase58()), { programId: PublicKey.default, keys: [], data: Buffer.alloc(0) });
vi.mock("./client", () => {
  const builder = { accountsPartial: () => builder, instruction: async () => ix() };
  return {
    getChain: () => ({
      base: { getBalance: async () => 0 },
      core: { methods: { setProfile: () => builder }, account: { matchState: { fetchNullable: async () => (sent() ? null : { inner: { stage: { closed: {} } }, payer: PublicKey.default }) } } },
      refundMatchIx: async (_signer: PublicKey, payer: PublicKey) => ix(payer),
      sendBase,
    }),
  };
});
vi.mock("@/lib/seat/seat-key", async (orig) => ({ ...(await orig<typeof import("@/lib/seat/seat-key")>()), seatKeys: () => ({ find: async () => seatOf.key, release: async () => undefined }) }));
vi.mock("./demo-client", () => ({ ensureSol }));
vi.mock("./read", async (orig) => ({ ...(await orig<typeof import("./read")>()), accountExists: async () => true }));
vi.mock("./core/ix", async (orig) => ({
  ...(await orig<typeof import("./core/ix")>()),
  buyGemasIxs: () => [ix()],
  cashOutIxs: (_c: unknown, o: { payer: PublicKey }) => [ix(o.payer)],
  closeMatchIx: (caller: PublicKey) => ix(caller),
}));

const noToken = async () => null;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const message = Buffer.from(new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: [] }).compileToV0Message().serialize()).toString("base64");
let calls: string[] = [];
const sent = () => calls.includes("/api/sponsor/submit");
/** The app's server with the sponsor paused. `refuses`: the code it answers a build with. */
function server(refuses: string | null = null) {
  calls = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    if (url === "/api/sponsor") return json(200, { relayer: relayer.toBase58(), paused: true, low: false });
    if (url === "/api/sponsor/build") return refuses ? json(503, { error: "no", code: refuses, sent: false }) : json(200, { message, meta: "{}", mac: "mac" });
    if (url === "/api/sponsor/submit") return json(200, { signature: "free" });
    if (url === "/api/sponsor/purchases") return json(200, { closed: false });
    if (url === "/api/age") return json(200, { confirmed: true });
    return json(404, {});
  });
}
const newSigner = () => ({ publicKey: Keypair.generate().publicKey, signSerialized: async (b: Uint8Array) => b, signTransaction: async (t: unknown) => t, signMessage: async () => new Uint8Array(64) }) as never;
const match = Keypair.generate().publicKey;
const matchId = `${match.toBase58()}-1`;
const plan = { problem: null, quote: { amount: 10_000_000n, received: 10_000_000n }, amount: 10_000_000n, minReceived: 1n, freeUsdc: 0n, payWith: "usdc", maxFeeBps: 1_500 } as never;
const game = { finalizeIx: async (c: PublicKey) => ix(c), finalize: () => sendBase(), refundUntabledIx: async (c: PublicKey) => ix(c), refundUntabled: () => sendBase(), closeAssignmentIx: async (c: PublicKey) => ix(c), closeAssignment: () => sendBase() } as never;

const refund = async (s: never) => (await import("./match-flow")).refundMatch(s, matchId, noToken);
const exits: Record<string, (s: never) => Promise<unknown>> = {
  "a cash-out": async (s) => (await import("../wallet/send")).cashOut(s, noToken, {} as never, plan),
  "a cancelled Match, by the wallet": refund,
  "a cancelled Match, by its seat key": async (s) => ((seatOf.key = newSigner()), refund(s)),
  "a saved result": async (s) => (await import("./game-finalize")).finalizeFree(game, s, noToken, {} as never),
  "a refund of a Match that got no table": async (s) => (await import("./game-finalize")).refundUntabledFree(game, s, noToken, match),
  "a closed Assignment": async (s) => (await import("./game-finalize")).closeAssignmentFree(game, s, noToken, {} as never),
};

beforeEach(() => {
  server();
  payers.length = 0;
  seatOf.key = null;
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe("while free transactions are paused", () => {
  for (const [name, send] of Object.entries(exits)) {
    it(`${name} is still asked of the server: Ana needs no SOL`, async () => {
      expect(await send(newSigner())).toBe("free");
      expect(sent()).toBe(true);
      expect(payers).toEqual([relayer.toBase58()]);
      expect(ensureSol).not.toHaveBeenCalled();
      expect(sendBase).not.toHaveBeenCalled();
    });
    it(`${name} is paid by the wallet when the server cannot pay for it`, async () => {
      server("sponsor-empty");
      expect(await send(newSigner())).toBe("own");
      expect(sent()).toBe(false);
      expect(sendBase).toHaveBeenCalledTimes(1);
    });
  }

  it("when the wallet has to pay for an exit, a little SOL is enough: no top-up to the 0.05 an entry asks for", async () => {
    server("sponsor-empty");
    for (const name of ["a cash-out", "a cancelled Match, by the wallet"]) await exits[name](newSigner());
    expect((ensureSol.mock.calls as unknown as unknown[][]).map((c) => c[2])).toEqual([5_000_000, 5_000_000]);
  });

  it("a settled Match is still closed by the relayer, its rent back to whoever paid it", async () => {
    const { finishMatchFree } = await import("./finish-match-client");
    expect(await finishMatchFree(newSigner(), noToken, match)).toMatchObject({ done: true, signatures: ["free"] });
    expect(payers).toEqual([relayer.toBase58()]);
  });

  it("a purchase and a profile are not asked for: the wallet pays", async () => {
    const others: Record<string, (s: never) => Promise<unknown>> = {
      purchase: async (s) => (await import("../wallet/send")).buyGemas(s, noToken, { config: null, tournament: null, account: {} } as never, plan),
      profile: async (s) => (await import("../identity/chain")).saveProfile(s, noToken, "Ana", { kind: "none" } as never),
    };
    for (const [name, send] of Object.entries(others)) {
      expect(await send(newSigner()), name).toBe("own");
      expect(calls, name).not.toContain("/api/sponsor/build");
    }
  });
});
