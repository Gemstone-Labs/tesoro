import { BorshInstructionCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import coreIdl from "./idl/tesoro_core.json";

const relayer = Keypair.generate().publicKey;
const rentPayer = Keypair.generate().publicKey;
const matchKey = Keypair.generate().publicKey;
const ixCoder = new BorshInstructionCoder(coreIdl as unknown as Idl);

/** The Match on chain: settled by its Game's finalize (stage Closed, account still open) until close_match lands. */
const state = vi.hoisted(() => ({ stage: "closed" as "active" | "closed" | "gone", sent: [] as { name: string; keys: string[] }[] }));

vi.mock("./client", () => ({
  getChain: () => ({
    core: { account: { matchState: { fetchNullable: async () => (state.stage === "gone" ? null : { inner: { stage: { [state.stage]: {} } }, payer: rentPayer }) } } },
  }),
}));
vi.mock("./sponsor-client", () => ({
  SponsorError: class extends Error {},
  sponsorStatus: async () => ({ paused: false, relayer: relayer.toBase58(), tables: [] }),
  sponsoredSend: async (_s: unknown, _t: unknown, ixs: { data: Buffer; keys: { pubkey: { toBase58(): string } }[] }[]) => {
    for (const ix of ixs) {
      const name = ixCoder.decode(ix.data)?.name ?? "unknown";
      state.sent.push({ name, keys: ix.keys.map((k) => k.pubkey.toBase58()) });
      if (name === "close_match") state.stage = "gone";
    }
    return `sig-${state.sent.length}`;
  },
}));

import { finishMatchFree } from "./finish-match-client";

const signer = { signSerialized: async (b: Uint8Array) => b } as never;

describe("finishMatchFree on the paid-entry core (the Game's finalize settles the Match in one step)", () => {
  beforeEach(() => {
    state.stage = "closed";
    state.sent = [];
  });

  it("closes a settled Match's account through the sponsor, its rent back to whoever paid it", async () => {
    const r = await finishMatchFree(signer, async () => null, matchKey);
    expect(r).toMatchObject({ done: true, signatures: ["sig-1"] });
    expect(state.sent).toEqual([{ name: "close_match", keys: [relayer.toBase58(), matchKey.toBase58(), rentPayer.toBase58()] }]);
  });

  it("sends nothing for a Match already closed away", async () => {
    state.stage = "gone";
    expect(await finishMatchFree(signer, async () => null, matchKey)).toMatchObject({ done: true, signatures: [] });
    expect(state.sent).toEqual([]);
  });

  it("leaves a Match still in play alone", async () => {
    state.stage = "active";
    expect(await finishMatchFree(signer, async () => null, matchKey)).toMatchObject({ done: false, stage: "active", signatures: [] });
    expect(state.sent).toEqual([]);
  });
});
