/**
 * Every instruction sent after boarding a Railcar car, by step: the step-off, the departure check and each step of the
 * finish (`finishRide`). The seat key's scope (lib/seat/seat-scope.ts, client) and the sponsor's seat-key rule
 * (server/sponsor/service.ts) both read their allow-lists from here, and `finishRide` refuses to send an instruction that
 * is not on its step's list, so a new step cannot be left off either allow-list.
 *
 * `close-ride` (Railcar's `close_car` once core froze the car) is a step no seat key can vouch for: by then core's car and its
 * seat marks are closed, so nothing names the Player's key. `open` (Tournaments alone, before a finalize they do not fit with)
 * names no car at all. The keeper's safety sweep sends both, paying itself.
 */
import type { TransactionInstruction } from "@solana/web3.js";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import railcarIdl from "../../lib/chain/idl/railcar.json";

export type FinishStep = "reveal" | "open" | "finalize" | "refund" | "refund-page" | "close" | "close-ride";
export type RideStepName = FinishStep | "depart" | "step-off";

type Program = "core" | "railcar";

/** Which program's instruction each step sends. */
export const RIDE_STEP_IXS: Record<RideStepName, readonly { program: Program; name: string }[]> = {
  depart: [{ program: "railcar", name: "check_departure" }],
  // a seated Player's own exit before departure, signed by the seat key (core's `acts_for`; seat-keys user story 9)
  "step-off": [{ program: "core", name: "step_off_many_seat_match" }],
  reveal: [{ program: "railcar", name: "reveal_ride" }],
  // the Tournaments a full car's finalize needs, when they do not fit with it (the sweep only)
  open: [{ program: "core", name: "open_tournament" }],
  // a Tournament that no longer takes TXP opens in the same transaction (`placedAccountsFor`)
  finalize: [
    { program: "railcar", name: "finalize" },
    { program: "core", name: "open_tournament" },
  ],
  refund: [{ program: "core", name: "refund_many_seat_match" }],
  // a refunding car is paid back page by page
  "refund-page": [{ program: "core", name: "refund_many_seat_page" }],
  // a Closed car's marks, pages and the car itself, as many as fit one transaction
  close: [
    { program: "core", name: "close_seat_mark" },
    { program: "core", name: "close_seat_page" },
    { program: "core", name: "close_many_seat_match" },
  ],
  "close-ride": [{ program: "railcar", name: "close_car" }],
};

type IdlLike = { address: string; instructions: { name: string; discriminator: number[] }[] };
const IDLS: Record<Program, IdlLike> = { core: coreIdl as IdlLike, railcar: railcarIdl as IdlLike };

const discOf = (program: Program, name: string): string => {
  const ix = IDLS[program].instructions.find((i) => i.name === name);
  if (!ix) throw new Error(`No instruction ${name} in the ${program} IDL`);
  return ix.discriminator.join(",");
};

/** Steps only the keeper's sweep sends (see above). */
export const SWEEP_ONLY_STEPS: readonly RideStepName[] = ["close-ride", "open"];

const all = (Object.keys(RIDE_STEP_IXS) as RideStepName[]).filter((s) => !SWEEP_ONLY_STEPS.includes(s)).flatMap((s) => RIDE_STEP_IXS[s]);

/** Every instruction name a seat key may ask for after boarding (the sponsor matches names it decoded per program). */
export const RIDE_STEP_NAMES: readonly string[] = [...new Set(all.map((i) => i.name))];

/** The same instructions as program id and discriminator (`programId:disc`). */
export const RIDE_STEP_KEYS: ReadonlySet<string> = new Set(all.map((i) => `${IDLS[i.program].address}:${discOf(i.program, i.name)}`));

/** Throws unless every instruction is one `step` sends. */
export function assertStepIxs(step: RideStepName, ixs: TransactionInstruction[]): void {
  const ok = new Set(RIDE_STEP_IXS[step].map((i) => `${IDLS[i.program].address}:${discOf(i.program, i.name)}`));
  for (const ix of ixs) {
    if (!ok.has(`${ix.programId.toBase58()}:${Array.from(ix.data.subarray(0, 8)).join(",")}`)) throw new Error(`The ${step} step sent an instruction that is not on its list (finish-steps.ts)`);
  }
}
