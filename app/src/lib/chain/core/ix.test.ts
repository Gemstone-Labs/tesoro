import { BorshInstructionCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "../idl/tesoro_core.json";
import { buyGemasIxs, cashOutIxs, joinMatchIx, openMatchIx, refreshListingIx } from "./ix";
import { accountPda, matchPda, pairPda, protectionsPda, tournamentPda } from "./pdas";
import type { CoreConfig } from "./state";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "./token";

const coder = new BorshInstructionCoder(coreIdl as unknown as Idl);
const decode = (ix: TransactionInstruction) => coder.decode(Buffer.from(ix.data)) as { name: string; data: Record<string, any> };
const k = () => Keypair.generate().publicKey;
const HOUR = 3_600;
const T7_END = 1_800_000_000;

const config: CoreConfig = {
  usdcMint: k(),
  usdoMint: k(),
  reserve: k(),
  feeAccount: k(),
  purchaseFeeBps: 1_500,
  cashoutFeeBps: 500,
  tournamentSecs: 7 * 24 * HOUR,
  sealGraceSecs: HOUR,
  latestTournament: 7n,
};
const core = { config, tournament: { n: 7n, start: T7_END - 7 * 24 * HOUR, end: T7_END, sealGraceSecs: HOUR, pool: 0n } };
const wallet = k();

describe("buyGemasIxs", () => {
  it("buys into the running Tournament with the fee the Player saw as the maximum", () => {
    const ixs = buyGemasIxs(core, { wallet, payer: wallet, amount: 10_000_000n, payWith: "usdc", maxFeeBps: 1_500, now: T7_END - 60 });
    expect(ixs.map((ix) => decode(ix).name)).toEqual(["buy_gemas"]);
    const { data } = decode(ixs[0]);
    expect([data.amount.toString(), data.max_fee_bps, Object.keys(data.pay_with)[0]]).toEqual(["10000000", 1_500, "Usdc"]);
    expect(ixs[0].keys.some((m) => m.pubkey.equals(tournamentPda(7n)))).toBe(true);
  });

  it("opens the next Tournament first once the latest has ended, and buys into that one", () => {
    const ixs = buyGemasIxs(core, { wallet, payer: wallet, amount: 1_000_000n, payWith: "usdo", maxFeeBps: 1_500, now: T7_END });
    expect(ixs.map((ix) => decode(ix).name)).toEqual(["open_tournament", "buy_gemas"]);
    expect(decode(ixs[0]).data.n.toString()).toBe("8");
    expect(ixs[1].keys.some((m) => m.pubkey.equals(tournamentPda(8n)))).toBe(true);
  });
});

describe("cashOutIxs", () => {
  it("makes sure the USDC account exists, then signs the amount and the minimum received", () => {
    const ixs = cashOutIxs(config, { wallet, payer: wallet, amount: 100_000_000n, minReceived: 95_000_000n });
    expect(ixs[0].programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    const { name, data } = decode(ixs[1]);
    expect([name, data.amount.toString(), data.min_received.toString()]).toEqual(["cash_out", "100000000", "95000000"]);
  });
});

describe("open and join", () => {
  const game = k();
  const seat = k();
  it("a Challenge opens private at its ladder size, with the wallet and the seat key signing", () => {
    const ix = openMatchIx({ payer: k(), wallet, seat, game, entry: 5_000_000n, private: true, n: 3n });
    const { name, data } = decode(ix);
    expect([name, data.entry.toString(), data.n.toString(), data.private]).toEqual(["open_match", "5000000", "3", true]);
    expect(ix.keys.filter((m) => m.isSigner).map((m) => m.pubkey.toBase58())).toEqual(expect.arrayContaining([wallet.toBase58(), seat.toBase58()]));
    expect(ix.keys.some((m) => m.pubkey.equals(matchPda(accountPda(wallet), 3n)))).toBe(true);
  });

  it("a Challenge for one Player names that Player's Account; any other Match names nobody", () => {
    const ben = accountPda(k());
    const named = decode(openMatchIx({ payer: k(), wallet, seat, game, entry: 5_000_000n, private: true, n: 3n, opponent: ben }));
    expect((named.data.opponent as PublicKey).equals(ben)).toBe(true);
    expect(decode(openMatchIx({ payer: k(), wallet, seat, game, entry: 5_000_000n, private: true, n: 3n })).data.opponent).toBeNull();
  });

  it("a join passes the opener's Protections last: core refuses it while the opener is away", () => {
    const opener = accountPda(k());
    const ix = joinMatchIx({ payer: k(), wallet, seat, game, entry: 5_000_000n, private: false, opener, n: 4n });
    const last = ix.keys[ix.keys.length - 1];
    expect([last.pubkey.equals(protectionsPda(opener)), last.isWritable, last.isSigner]).toEqual([true, false, false]);
  });

  it("refresh_listing names the Game's record, program and ProgramData, and nothing signs but the fee payer", () => {
    const ix = refreshListingIx(game);
    expect(decode(ix).name).toBe("refresh_listing");
    expect(ix.keys.map((m) => [m.isSigner, m.isWritable])).toEqual([[false, true], [false, false], [false, false]]);
    expect(ix.keys[1].pubkey.equals(game)).toBe(true);
  });

  it("a join names the opener's Match and the pair record, on the terms it accepts", () => {
    const opener = accountPda(k());
    const ix = joinMatchIx({ payer: k(), wallet, seat, game, entry: 5_000_000n, private: false, opener, n: 4n });
    const { name, data } = decode(ix);
    expect([name, data.private]).toEqual(["join_match", false]);
    expect(ix.keys.some((m) => m.pubkey.equals(matchPda(opener, 4n)))).toBe(true);
    expect(ix.keys.some((m) => m.pubkey.equals(pairPda(opener, accountPda(wallet))))).toBe(true);
  });
});
