import { BorshInstructionCoder, type Idl } from "@coral-xyz/anchor";
import { ComputeBudgetProgram, Keypair, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { buildRecorder } from "./record-build";
import { CORE_ID } from "./rules";

const coder = new BorshInstructionCoder(coreIdl as unknown as Idl);

function rig(fail = false) {
  const relayer = Keypair.generate();
  const sent: VersionedTransaction[] = [];
  let clock = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const chain = {
    latestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
    send: async (raw: Uint8Array) => {
      sent.push(VersionedTransaction.deserialize(raw));
      await gate;
      if (fail) throw new Error("custom program error: 0x177b");
      return "sig";
    },
  };
  return { relayer, sent, release, record: buildRecorder(relayer, chain, () => clock), tick: (ms: number) => (clock += ms) };
}

describe("recording a Game's build for the sponsor", () => {
  it("sends refresh_listing alone, signed and paid by the relayer, with the largest compute limit", async () => {
    const r = rig();
    const game = Keypair.generate().publicKey;
    r.release();
    await r.record(game);
    const m = r.sent[0].message;
    expect(m.staticAccountKeys[0].equals(r.relayer.publicKey)).toBe(true);
    expect(m.header.numRequiredSignatures).toBe(1);
    const ixs = m.compiledInstructions.map((i) => ({ program: m.staticAccountKeys[i.programIdIndex], data: Buffer.from(i.data) }));
    expect(ixs.map((i) => i.program.toBase58())).toEqual([ComputeBudgetProgram.programId.toBase58(), CORE_ID.toBase58()]);
    expect(ixs[0].data.readUInt32LE(1)).toBe(1_400_000);
    expect(coder.decode(ixs[1].data)?.name).toBe("refresh_listing");
  });

  it("requests that arrive together share one send, per Game", async () => {
    const r = rig();
    const [a, b] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
    const all = [r.record(a), r.record(a), r.record(b)];
    await new Promise((x) => setTimeout(x, 0));
    r.release();
    await Promise.all(all);
    expect(r.sent).toHaveLength(2);
  });

  it("a refresh that failed is not sent again for a minute", async () => {
    const r = rig(true);
    const game = Keypair.generate().publicKey;
    r.release();
    await expect(r.record(game)).rejects.toThrow("0x177b");
    await expect(r.record(game)).rejects.toThrow("a moment ago");
    expect(r.sent).toHaveLength(1);
    r.tick(60_000);
    await expect(r.record(game)).rejects.toThrow("0x177b");
    expect(r.sent).toHaveLength(2);
  });
});
