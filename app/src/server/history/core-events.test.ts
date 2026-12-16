import { BN } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { decodeMatchRecords } from "./events";
import { eventIx } from "./fixtures/core-delivery";
import { partiesOf } from "./ingest";

const opener = Keypair.generate().publicKey;
const ana = opener;
const ben = Keypair.generate().publicKey;
const game = Keypair.generate().publicKey;
const closed = (kind: number, winner: number, priv: boolean) => ({
  opener,
  n: new BN(4),
  game,
  kind,
  winner,
  entry: new BN(5_000_000),
  private: priv,
  asset: 0,
  a_player: ana,
  b_player: ben,
  opened_at: new BN(1_000),
  ts: new BN(1_100),
});
const won = (priv: boolean) => ({
  opener,
  n: new BN(4),
  game,
  entry: new BN(5_000_000),
  player: ana,
  loser: ben,
  private: priv,
  gemas: new BN(priv ? 10_000_000 : 0),
  txp: new BN(priv ? 0 : 500),
  tournament: new BN(7),
  asset: 0,
  opened_at: new BN(1_000),
  ts: new BN(1_100),
});

describe("core Match events in the history", () => {
  it("a public win: the Match closes with its result and the winner's TXP", () => {
    const records = decodeMatchRecords([eventIx("MatchClosed", closed(0, 0, false)), eventIx("MatchWon", won(false))]);
    expect(records.map((r) => r.type)).toEqual(["start", "settled", "won"]);
    expect(records[0]).toMatchObject({ type: "start", kind: 0, winnerSide: 0, entry: 5, entryExact: "5000000", aPlayer: ana.toBase58(), bPlayer: ben.toBase58(), challenge: false, fees: [0, 0, 0] });
    expect(records[2]).toMatchObject({ type: "won", winner: ana.toBase58(), loser: ben.toBase58(), txp: 500, tournament: 7, challenge: false });
  });

  it("an unjoined Match that was cancelled has no second side and no winner", () => {
    const [start] = decodeMatchRecords([eventIx("MatchClosed", { ...closed(3, 255, true), b_player: PublicKey.default })]);
    expect(start).toMatchObject({ kind: 3, winnerSide: null, bPlayer: null, challenge: true });
  });

  it("a car's boarding events (no opener in them) carry no history record and never throw (local-stack proof)", () => {
    const car = Keypair.generate().publicKey;
    expect(decodeMatchRecords([eventIx("SeatTaken", { car, seat: 0, player: ana, signer: ben })])).toEqual([]);
    expect(decodeMatchRecords([eventIx("SeatSteppedOff", { car, seat: 0, player: ana, gemas: new BN(1_000_000) })])).toEqual([]);
    expect(decodeMatchRecords([eventIx("ManySeatDeparted", { car, aboard: 5, tournament: new BN(1) })])).toEqual([]);
  });

  it("ignores the same bytes from any other program", () => {
    expect(decodeMatchRecords([eventIx("MatchClosed", closed(0, 0, false), Keypair.generate().publicKey.toBase58())])).toEqual([]);
  });
});

describe("partiesOf", () => {
  const start = (kind: number, winnerSide: 0 | 1 | null, priv: boolean) => {
    const [r] = decodeMatchRecords([eventIx("MatchClosed", closed(kind, winnerSide ?? 255, priv))]);
    if (r.type !== "start") throw new Error("not a start");
    return r;
  };
  const deltas = (kind: number, winnerSide: 0 | 1 | null, priv: boolean) => partiesOf(start(kind, winnerSide, priv)).map((p) => [p.account, p.result, p.delta, p.delta_exact]);

  it("a public win burns both entries", () => {
    expect(deltas(0, 0, false)).toEqual([
      [ana.toBase58(), "won", -5, "-5000000"],
      [ben.toBase58(), "lost", -5, "-5000000"],
    ]);
  });
  it("a private win moves the loser's entry to the winner", () => {
    expect(deltas(0, 1, true)).toEqual([
      [ana.toBase58(), "lost", -5, "-5000000"],
      [ben.toBase58(), "won", 5, "5000000"],
    ]);
  });
  it("draws and refunds move nothing", () => {
    expect(deltas(2, null, false).map((d) => d[2])).toEqual([0, 0]);
    expect(deltas(1, null, true).map((d) => [d[1], d[2]])).toEqual([["no-show", 0], ["no-show", 0]]);
  });
});
