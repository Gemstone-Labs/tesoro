// Offline calibration for the prize comparison. All recipients have distinct keys.
import { PublicKey } from "@solana/web3.js";
import { pack } from "../src/tournament-run.ts";
import { paySmallIxs } from "../../app/src/lib/chain/core/tournament-ix.ts";

const key = () => PublicKey.unique();
const payer = key(), usdoMint = key();
const groups = Array.from({ length: 24 }, (_, prize) =>
  paySmallIxs({ n: 1n, prize, record: key(), account: key(), wallet: key(), excluded: false, usdoMint, payer }),
);
console.log(pack(payer, "pay_small", groups).map((tx) => tx.count));
