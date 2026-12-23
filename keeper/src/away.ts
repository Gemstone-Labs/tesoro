import type { PublicKey } from "@solana/web3.js";
import { isAwayAt } from "../../app/src/lib/chain/away-plan.ts";
import { protectionsPda } from "../../app/src/lib/chain/core/pdas.ts";
import type { Reader } from "./reader.ts";

/**
 * The away job: an Open Match whose opener went on a Break or Self-Excluded is refunded for them. Core refuses its join
 * (`OpenerAway`) and lets anyone send `refund_match` with the opener's Protections among the remaining accounts (the
 * refund builder always passes it for an Open Match), which ends it as Cancelled and gives the entry back, to the Entry
 * Limit too. A paired Match plays out. The safety sweep runs this every 5 minutes for the Open Matches it read.
 *
 * Returns the addresses of the Matches to refund: one batched read of the openers' Protections.
 */
export async function awayOpeners(read: Reader, open: { address: PublicKey; opener?: PublicKey }[], now: number): Promise<Set<string>> {
  const rows = open.filter((m): m is { address: PublicKey; opener: PublicKey } => !!m.opener);
  const byOpener = new Map(rows.map((m) => [m.opener.toBase58(), m.opener]));
  const openers = [...byOpener.values()];
  const infos = await read.many(openers.map(protectionsPda));
  const away = new Set(openers.filter((_, i) => isAwayAt(infos[i]?.data, now)).map((k) => k.toBase58()));
  return new Set(rows.filter((m) => away.has(m.opener.toBase58())).map((m) => m.address.toBase58()));
}
