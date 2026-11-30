import { describe, expect, it } from "vitest";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import coreIdl from "./idl/tesoro_core.json";
import { CHUNK_CU_TARGET, COMPUTE_EXHAUSTED, sizeByCompute, unitsOf } from "./settle-plan";

const CORE = coreIdl.address;
const ix = new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(0) });

/** A chunk whose compute is `base` to load plus `perStep` a step (the shape the LiteSVM measurements show). */
function chunks(base: number, perStep: number, most: number) {
  const tried: number[] = [];
  const plan = async (steps: number) => {
    tried.push(steps);
    return { ix, steps: Math.min(steps, most), units: base + perStep * Math.min(steps, most) };
  };
  return { tried, plan, units: (steps: number) => base + perStep * steps };
}

describe("sizing a chunk to the compute target", () => {
  it("a 7-step many-seat chunk of staking-token fee cuts (247k) takes fewer steps until it is under 125k", async () => {
    // Railcar ticket 19, 100 seats with jitoSOL Positions: about 40k to load and 30k a step.
    const c = chunks(40_000, 30_000, 7);
    const log: string[] = [];
    const sized = await sizeByCompute(7, c.plan, async () => c.units(c.tried.at(-1)!), (m) => log.push(m));
    expect(sized!.steps).toBe(2);
    expect(c.units(sized!.steps)).toBeLessThanOrEqual(CHUNK_CU_TARGET);
    expect(c.tried).toEqual([7, 3, 2]);
    expect(log).toHaveLength(2);
  });

  it("a chunk under the target goes as planned, simulated once", async () => {
    const c = chunks(40_000, 10_000, 7);
    let simulated = 0;
    const sized = await sizeByCompute(7, c.plan, async () => (simulated++, c.units(7)));
    expect([sized!.steps, simulated]).toEqual([7, 1]);
  });

  it("without a simulator, or when it cannot measure, the chunk goes as planned", async () => {
    expect((await sizeByCompute(7, chunks(40_000, 30_000, 7).plan))!.steps).toBe(7);
    expect((await sizeByCompute(7, chunks(40_000, 30_000, 7).plan, async () => null))!.steps).toBe(7);
  });

  it("one step over the target still goes: nothing smaller exists", async () => {
    const log: string[] = [];
    const sized = await sizeByCompute(7, chunks(40_000, 200_000, 7).plan, async () => 900_000, (m) => log.push(m));
    expect(sized!.steps).toBe(1);
    expect(log.at(-1)).toMatch(/^WARN a one-step chunk/);
  });

  it("nothing left to plan: no chunk", async () => {
    expect(await sizeByCompute(7, async () => null, async () => 1)).toBeNull();
  });
});

describe("a simulation that runs out of compute", () => {
  /** As web3.js reports it for a chunk behind its compute budget instruction. */
  const exhausted = { err: { InstructionError: [1, "ComputationalBudgetExceeded"] }, unitsConsumed: 400_000 };

  it("a multi-step chunk takes fewer steps before it is sent", async () => {
    const c = chunks(40_000, 10_000, 7);
    const sized = await sizeByCompute(7, c.plan, async () => unitsOf(c.tried.at(-1)! > 2 ? exhausted : { err: null, unitsConsumed: 60_000 }));
    expect([c.tried, sized!.steps]).toEqual([[7, 3, 1], 1]);
  });

  it("is recognised when the meter runs out inside the program, which fails as ProgramFailedToComplete", () => {
    // As a Railcar chunk on tesoro_core reports it with too small a limit (LiteSVM, deployed program).
    const logs = ["Program log: Instruction: ManySeatChunk", `Program ${CORE} consumed 59850 of 59850 compute units`, `Program ${CORE} failed: exceeded CUs meter at BPF instruction`];
    expect(unitsOf({ err: { InstructionError: [1, "ProgramFailedToComplete"] }, logs })).toBe(COMPUTE_EXHAUSTED);
  });

  it("is not assumed when a program's own log merely says the phrase", () => {
    for (const line of ["Program log: exceeded CUs meter", `Program log: Program ${CORE} failed: exceeded CUs meter at BPF instruction`, `Program ${CORE} failed: custom program error: exceeded CUs meter`])
      expect(unitsOf({ err: { InstructionError: [1, "ProgramFailedToComplete"] }, logs: [line, `Program ${CORE} failed: SBF program panicked`] }), line).toBeNull();
  });

  it("recognises the runtime's compute-budget failure from an inner program", () => {
    const logs = [`Program ${CORE} failed: Computational budget exceeded`];
    expect(unitsOf({ err: { InstructionError: [0, "ProgramFailedToComplete"] }, logs })).toBe(COMPUTE_EXHAUSTED);
    expect(unitsOf({ err: { InstructionError: [0, "ProgramFailedToComplete"] }, logs: [`Program log: ${logs[0]}`] })).toBeNull();
  });

  it("is not assumed for any other failure", () => {
    for (const err of [{ InstructionError: [1, { Custom: 6402 }] }, { InstructionError: [1, "ProgramFailedToComplete"] }, "BlockhashNotFound"])
      expect(unitsOf({ err, unitsConsumed: 3_100, logs: ["Program X failed: SBF program panicked"] })).toBeNull();
  });

  it("with one step left, sends nothing: the planner throws after trying every smaller chunk", async () => {
    const c = chunks(40_000, 10_000, 7);
    await expect(sizeByCompute(7, c.plan, async () => unitsOf(exhausted))).rejects.toThrow(/compute exhausted/);
    expect(c.tried).toEqual([7, 3, 1]);
  });
});

describe("the compute a simulation reports", () => {
  it("is unknown when the simulation failed: a chunk that fails early uses little and must not look small", () => {
    expect(unitsOf({ err: { InstructionError: [0, { Custom: 6402 }] }, unitsConsumed: 3_100 })).toBeNull();
    expect(unitsOf({ err: null, unitsConsumed: 118_400 })).toBe(118_400);
    expect(unitsOf({ err: null })).toBeNull();
  });
});
