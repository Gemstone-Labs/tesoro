import coreIdl from "../../app/src/lib/chain/idl/tesoro_core.json" with { type: "json" };

/** Program ids of the Games and tesoro_core in this repo (devnet ids; mainnet ids are passed with `--program name=ID` when they differ). */
export const PROGRAMS = {
  tesoro_core: coreIdl.address,
  block_puzzle: "5WVV5k7ZrLP4LQ6mTpToLppF41cq2kasmW2bTnXVo7dj",
  holdem: "CjhY1WkwetHYx56uvqRGGA3XuyShXrALSZkB3GjVusbE",
  trading_duel: "CNETsX9Gc78iApRNiGyAtiERKiHeD1yhHS8MwrfBAYyj",
} as const;
export type ProgramName = keyof typeof PROGRAMS;
