import { BN, BorshCoder, type Idl } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { createHash } from "node:crypto";
import coreIdl from "../../../lib/chain/idl/tesoro_core.json";
import type { InnerInstruction } from "../events";
import type { RawTx } from "../webhook";

/**
 * Test deliveries on the paid-entry tesoro_core. The Helius fixtures were recorded on the old core: their envelopes (signatures,
 * slots, account keys, the Game's outer instructions) are real, their event-CPIs are not the new core's. `withCoreEvents` keeps the
 * envelope and puts the new core's event-CPIs in place of the old ones.
 */
export const CORE = new PublicKey(coreIdl.address);
export const EVENT_AUTHORITY = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], CORE)[0];
const types = new BorshCoder(coreIdl as unknown as Idl).types;

/** The bytes of a core event-CPI carrying `name` (fields in the IDL's snake_case). */
export function eventData(name: string, data: object): Buffer {
  return Buffer.concat([Buffer.from("e445a52e51cb9a1d", "hex"), createHash("sha256").update(`event:${name}`).digest().subarray(0, 8), types.encode(name, data)]);
}

/** A core event-CPI as `decodeMatchRecords` reads it. */
export const eventIx = (name: string, data: object, programId = CORE.toBase58()): InnerInstruction => ({ programId, accounts: [EVENT_AUTHORITY.toBase58()], data: eventData(name, data) });

export interface Closed {
  opener: PublicKey;
  n: bigint;
  game: PublicKey;
  /** 0 win, 1 no-show, 2 draw, 3 cancelled, 4 abandoned, 5 Game upgraded, 6 refunded by the Game. */
  kind: number;
  /** 0 the opener, 1 the joiner; omitted when nobody won. */
  winner?: 0 | 1;
  /** Base units (5 Gemas = 5,000,000). */
  entry?: bigint;
  private?: boolean;
  a: PublicKey;
  b: PublicKey | null;
  tournament?: bigint;
  openedAt?: number;
  ts?: number;
}

/** The events core emits when a Match closes: `MatchClosed`, and `MatchWon` after a win (100 TXP per Gema in a public Match). */
export function closeEvents(c: Closed): { name: string; data: object }[] {
  const entry = c.entry ?? 5_000_000n;
  const priv = c.private ?? false;
  const common = { opener: c.opener, n: new BN(c.n.toString()), game: c.game, entry: new BN(entry.toString()), private: priv, asset: 0, opened_at: new BN(c.openedAt ?? 1_000), ts: new BN(c.ts ?? 1_100) };
  const closed = { ...common, kind: c.kind, winner: c.winner ?? 255, a_player: c.a, b_player: c.b ?? PublicKey.default };
  if (c.kind !== 0 || c.winner === undefined || !c.b) return [{ name: "MatchClosed", data: closed }];
  const [player, loser] = c.winner === 0 ? [c.a, c.b] : [c.b, c.a];
  const won = { ...common, player, loser, gemas: new BN(priv ? (entry * 2n).toString() : "0"), txp: new BN(priv ? "0" : ((entry / 1_000_000n) * 100n).toString()), tournament: new BN(priv ? "0" : (c.tournament ?? 1n).toString()) };
  return [{ name: "MatchClosed", data: closed }, { name: "MatchWon", data: won }];
}

/** `tx` with its inner instructions replaced by these core event-CPIs, under the transaction's last outer instruction. */
export function withCoreEvents(tx: RawTx, events: { name: string; data: object }[]): RawTx {
  const out = structuredClone(tx);
  const keys = out.transaction.message.accountKeys;
  const all = () => [...keys, ...(out.meta?.loadedAddresses?.writable ?? []), ...(out.meta?.loadedAddresses?.readonly ?? [])];
  const indexOf = (k: PublicKey) => {
    const i = all().indexOf(k.toBase58());
    if (i >= 0) return i;
    if (out.meta?.loadedAddresses?.writable?.length || out.meta?.loadedAddresses?.readonly?.length) throw new Error("cannot add a key to a transaction that loads addresses");
    keys.push(k.toBase58());
    return keys.length - 1;
  };
  const core = indexOf(CORE);
  const authority = indexOf(EVENT_AUTHORITY);
  const outer = (out.transaction.message.instructions ?? []).length - 1;
  out.meta = { ...out.meta!, err: null, innerInstructions: [{ index: outer, instructions: events.map((e) => ({ programIdIndex: core, accounts: [authority], data: bs58.encode(eventData(e.name, e.data)) })) }] };
  return out;
}
