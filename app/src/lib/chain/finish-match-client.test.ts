import { Keypair, PublicKey } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const relayer = Keypair.generate().publicKey;
const matchKey = Keypair.generate().publicKey;
const source = Keypair.generate().publicKey;

// `ledger`, when set, is a run of `of` steps behind a cursor: chunks credit each step they pass, and a dry run of more than
// `room` steps runs out of compute.
const state = vi.hoisted(() => ({ stage: "settling", pagesExist: false, sent: [] as string[], ledger: null as null | { of: number; line: number; cuts: number; steps: number; room: number; simulated: number[]; credited: number[] } }));

vi.mock("./client", () => ({
  getChain: () => ({
    core: { account: { matchState: { fetchNullable: async () => (state.stage === "closed" ? null : { stage: state.stage }) } } },
    base: {
      getAddressLookupTable: async () => ({ value: null }),
      getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111" }),
      simulateTransaction: async (tx: { message: { compiledInstructions: { data: Uint8Array }[] } }) => {
        const steps = tx.message.compiledInstructions.at(-1)!.data[0];
        state.ledger!.simulated.push(steps);
        return { value: steps > state.ledger!.room ? { err: { InstructionError: [1, "ComputationalBudgetExceeded"] }, unitsConsumed: 400_000 } : { err: null, unitsConsumed: 60_000 } };
      },
    },
  }),
}));
vi.mock("./sponsor-client", () => ({
  SponsorError: class extends Error {},
  sponsorStatus: async () => ({ paused: false, relayer: relayer.toBase58(), tables: [] }),
  sponsoredSend: async (_s: unknown, _t: unknown, ixs: { data: Buffer }[]) => {
    const ledger = state.ledger;
    if (ledger) {
      const steps = ixs[0].data[0];
      if (steps > ledger.room) throw new Error(`a chunk of ${steps} steps was sent and runs out of compute`);
      for (let i = 0; i < steps && ledger.line < ledger.of; i++, ledger.steps++) {
        // a step that takes part of a fee cut counts, and moves neither the phase nor the line
        if (ledger.cuts > 0) ledger.cuts--;
        else ledger.credited.push(ledger.line++);
      }
      if (ledger.line === ledger.of) state.stage = "closed";
      return `sig-${ledger.line}`;
    }
    const tag = ixs.length === 1 && ixs[0].data.length === 5 ? ixs[0].data.toString() : `pages:${ixs.length}`;
    state.sent.push(tag);
    if (tag.startsWith("pages")) state.pagesExist = true;
    if (tag === "chunk") state.stage = "closed";
    return `sig-${tag}`;
  },
}));
vi.mock("./settle-plan", async (importOriginal) => {
  const real = await importOriginal<typeof import("./settle-plan")>();
  const { TransactionInstruction } = await import("@solana/web3.js");
  return {
    ...real,
    connReader: () => ({}),
    viewOf: (address: PublicKey, a: { stage: string }) => ({ address, stage: a.stage, inner: { run: {} } }),
    loadMatch: async () => ({ stores: [{}] }),
    runOf: () => ({ phaseI: 0, lineI: state.ledger?.line ?? 0, steps: state.ledger?.steps ?? 0 }),
    sourcesAhead: () => [],
    // The page step the finishes share: the two pages a fee cut of this Source needs, until they exist.
    cutPageIxs: async (_read: unknown, payer: PublicKey) => (state.pagesExist ? [] : [real.initCkptPageIx(payer, source, 1, 0), real.initCkptPageIx(payer, source, 3, 0)]),
    // Over a ledger, the shared sizing loop with the page's own simulator; the planner underneath is the keeper's tests'.
    planSizedChunk: async (env: Parameters<typeof real.planSizedChunk>[0]) => {
      const chunk = (steps: number) => ({ ix: new TransactionInstruction({ programId: relayer, keys: [], data: Buffer.from([steps]) }), steps, missing: [] });
      if (state.ledger) return real.sizeByCompute(6, async (steps) => chunk(steps), env.simulate);
      return { ix: new TransactionInstruction({ programId: relayer, keys: [], data: Buffer.from("chunk") }), missing: [] };
    },
    fits: async () => true,
  };
});

import { finishMatchFree } from "./finish-match-client";

const signer = { signSerialized: async (b: Uint8Array) => b } as never;

describe("finishMatchFree with a checkpoint page the chunk needs", () => {
  beforeEach(() => {
    state.stage = "settling";
    state.pagesExist = false;
    state.sent = [];
  });

  it("creates the missing pages through the sponsor and then sends the chunk", async () => {
    const r = await finishMatchFree(signer, async () => null, matchKey);
    expect(r.stalled).toBeUndefined();
    expect(r.done).toBe(true);
    expect(state.sent).toEqual(["pages:2", "chunk"]);
  });
});

describe("finishMatchFree with a chunk that runs out of compute", () => {
  const SEVEN = [0, 1, 2, 3, 4, 5, 6];
  beforeEach(() => {
    state.stage = "settling";
    state.pagesExist = true;
    state.ledger = { of: 7, line: 0, cuts: 0, steps: 0, room: 2, simulated: [], credited: [] };
  });

  it("sends only smaller chunks that fit, and pays each step once", async () => {
    expect((await finishMatchFree(signer, async () => null, matchKey)).done).toBe(true);
    expect(state.ledger!.simulated[0]).toBe(6);
    expect(state.ledger!.credited).toEqual(SEVEN);
  });

  it("goes on after a one-step chunk that took only part of a fee cut", async () => {
    Object.assign(state.ledger!, { room: 1, cuts: 2 });
    const r = await finishMatchFree(signer, async () => null, matchKey);
    expect([r.done, r.stalled]).toEqual([true, undefined]);
    expect(state.ledger!.credited).toEqual(SEVEN);
  });

  it("throws when one step runs out, and a later call resumes from what landed", async () => {
    const ledger = state.ledger!;
    // The run reaches step 3, where not even one step fits.
    Object.defineProperty(ledger, "room", { get: () => (ledger.line < 3 ? 1 : 0), configurable: true });
    await expect(finishMatchFree(signer, async () => null, matchKey)).rejects.toThrow(/compute exhausted/);
    expect(ledger.credited).toEqual([0, 1, 2]);
    Object.defineProperty(ledger, "room", { value: 2 });
    expect((await finishMatchFree(signer, async () => null, matchKey)).done).toBe(true);
    expect(ledger.credited).toEqual(SEVEN);
  });
});
