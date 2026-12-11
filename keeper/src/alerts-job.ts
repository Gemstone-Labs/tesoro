import { PublicKey } from "@solana/web3.js";
import type { Ctx } from "./act.ts";
import type { AlertConfig, Watch } from "./alerts.ts";

/** The keys to watch: SOL for the keeper, the oracle and the relayer. */
export function watches(ctx: Ctx, cfg: AlertConfig): Watch[] {
  const out: Watch[] = [];
  const sol = (who: "keeper" | "oracle" | "relayer", address: string | undefined) =>
    address && out.push({ key: `balance:${who}:solana`, label: `${who} on Solana`, unit: "SOL", min: cfg.minSol[who], address, net: "solana" });
  sol("keeper", ctx.payer.publicKey.toBase58());
  sol("oracle", cfg.addresses.oracleSol);
  sol("relayer", cfg.addresses.relayerSol);
  return out;
}

export async function balanceOf(ctx: Ctx, w: Watch): Promise<number> {
  return (await ctx.conn.getBalance(new PublicKey(w.address))) / 1e9;
}
