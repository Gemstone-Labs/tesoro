import { BN, BorshAccountsCoder, BorshInstructionCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { SeatKeyManager, memorySeatKeyStore, setSeatKeysForTest } from "@/lib/seat/seat-key";
import { accountPda, matchPda } from "./core/pdas";
import { matchKeyOf } from "./match-id";
import coreIdl from "./idl/tesoro_core.json";
import { GAME_IDS } from "./games";

type Ix = { programId: PublicKey; keys: { pubkey: PublicKey; isSigner: boolean }[]; data: Buffer };
const sent: { signer: ChainSigner; ixs: Ix[]; opts: Record<string, unknown> }[] = [];
const requestTable = vi.fn(async () => true);
const listed = vi.fn<(...a: unknown[]) => Promise<undefined>>(async () => undefined);
let tableNeeded = false;
const accounts = new Map<string, Buffer>();
const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);

vi.mock("./client", () => ({ getChain: () => ({ base: { getAccountInfo: async (k: PublicKey) => (accounts.has(k.toBase58()) ? { data: accounts.get(k.toBase58()) } : null) } }) }));
vi.mock("./game-listing", () => ({ assertGameListed: (...a: unknown[]) => listed(...(a as [])) }));
vi.mock("./sponsor-client", async (orig) => ({ ...(await orig<typeof import("./sponsor-client")>()), requestTable: (...a: unknown[]) => requestTable(...(a as [])) }));
vi.mock("./entry", async (orig) => ({
  ...(await orig<typeof import("./entry")>()),
  sendEntryTx: async (signer: ChainSigner, _t: unknown, build: (p: PublicKey, s: boolean) => Promise<Ix[]>, opts: Record<string, unknown> = {}) => {
    sent.push({ signer, ixs: await build(signer.publicKey, false), opts });
    return { sig: "sig", sponsored: false, table: tableNeeded };
  },
}));

import { joinEntry, openEntry } from "./entry-flow";

const walletKp = Keypair.generate();
const wallet: ChainSigner = { publicKey: walletKp.publicKey, signTransaction: async (t) => t, signMessage: async () => new Uint8Array(64) };
const ixDef = (name: string) => (coreIdl.instructions as { name: string; accounts: { name: string }[]; args: { name: string }[] }[]).find((i) => i.name === name)!;
const seatAt = (name: string) => ixDef(name).accounts.findIndex((a) => a.name === "seat_signer");
const ixCoder = new BorshInstructionCoder(coreIdl as unknown as Idl);
const args = (name: string, ix: Ix) => {
  const d = ixCoder.decode(ix.data)!;
  expect(d.name).toBe(name);
  return d.data as { entry: { toString(): string }; private: boolean; asset: number; opponent: PublicKey | null };
};
let manager: SeatKeyManager;

const putAccount = async (authority: PublicKey, nextMatch: bigint) =>
  accounts.set(accountPda(authority).toBase58(), await coder.encode("TesoroAccount", { bump: 1, authority, gemas: new BN(15_000_000), next_match: new BN(nextMatch.toString()), open_matches: 0 }));

beforeEach(async () => {
  sent.length = 0;
  accounts.clear();
  requestTable.mockClear();
  listed.mockClear();
  tableNeeded = false;
  manager = new SeatKeyManager({ store: memorySeatKeyStore() });
  setSeatKeysForTest(manager);
  await putAccount(walletKp.publicKey, 5n);
});

describe("opening a Match", () => {
  it("makes the seat key under the Match's key, names it in open_match, and takes the entry in base units", async () => {
    const out = await openEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 5, private: false });
    const me = accountPda(walletKp.publicKey);
    expect(out.key).toBe(matchKeyOf({ opener: me.toBase58(), n: 5n }));
    const seat = (await manager.find(out.key, walletKp.publicKey))!;
    const ix = sent[0].ixs[0];
    expect(ix.keys[seatAt("open_match")].pubkey.equals(seat.publicKey)).toBe(true);
    expect(ix.keys[seatAt("open_match")].isSigner).toBe(true);
    const a = args("open_match", ix);
    expect(BigInt(a.entry.toString())).toBe(5_000_000n);
    expect(a.private).toBe(false);
    expect(sent[0].signer.publicKey.equals(walletKp.publicKey)).toBe(true);
    expect((sent[0].signer as unknown as { seatKey: PublicKey }).seatKey.equals(seat.publicKey)).toBe(true);
  });

  it("a public Match checks the Game is listed; a Challenge checks that its build is recorded", async () => {
    await openEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 1, private: false });
    expect(listed).toHaveBeenCalledTimes(1);
    expect(listed.mock.calls[0][3]).toBe(false);
    await openEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 1, private: true });
    expect(listed).toHaveBeenCalledTimes(2);
    expect(listed.mock.calls[1][3]).toBe(true);
    expect(args("open_match", sent[1].ixs[0]).private).toBe(true);
  });

  it("a Challenge for one Player carries that Player's Account; a public Match and an open link carry none", async () => {
    const ben = accountPda(Keypair.generate().publicKey);
    await openEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 1, private: true, opponent: ben });
    await openEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 1, private: true });
    expect((args("open_match", sent[0].ixs[0]).opponent as PublicKey).equals(ben)).toBe(true);
    expect(args("open_match", sent[1].ixs[0]).opponent).toBeNull();
  });

  it("opens every Trading Duel on SOL (`meta.asset` 0), public or Challenge, and every Hold'em at turbo speed (1)", async () => {
    await openEntry({ signer: wallet, getToken: async () => null, game: "trading-duel", entry: 1, private: false });
    await openEntry({ signer: wallet, getToken: async () => null, game: "trading-duel", entry: 1, private: true });
    await openEntry({ signer: wallet, getToken: async () => null, game: "holdem", entry: 1, private: false });
    expect(sent.map((t) => args("open_match", t.ixs[0]).asset)).toEqual([0, 0, 1]);
  });

  it("reuses the key when the page reloads before the Match lands (same n, same key)", async () => {
    const a = await openEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 5, private: false });
    const first = (await manager.find(a.key, walletKp.publicKey))!;
    setSeatKeysForTest(new SeatKeyManager({ store: (manager as unknown as { store: ReturnType<typeof memorySeatKeyStore> }).store }));
    await openEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 5, private: false });
    expect(sent[1].ixs[0].keys[seatAt("open_match")].pubkey.equals(first.publicKey)).toBe(true);
  });

  it("refuses without an Account, and refuses a seat key as the wallet", async () => {
    accounts.clear();
    await expect(openEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 5, private: false })).rejects.toThrow("Your Account isn't set up yet.");
    await putAccount(walletKp.publicKey, 5n);
    const seat = await manager.forMatch(`${Keypair.generate().publicKey.toBase58()}-1`, walletKp.publicKey);
    await expect(openEntry({ signer: seat, getToken: async () => null, game: "block-puzzle", entry: 5, private: false })).rejects.toThrow("An entry is signed by the wallet.");
  });
});

describe("joining a Match", () => {
  const openerWallet = Keypair.generate().publicKey;
  const opener = accountPda(openerWallet);
  const putMatch = async (n: bigint) =>
    accounts.set(
      matchPda(opener, n).toBase58(),
      await coder.encode("MatchState", {
        bump: 1,
        rules_version: 2,
        inner: {
          id: { opener: [...opener.toBytes()], n: new BN(n.toString()) },
          meta: { private: true, asset: 0 },
          game: [...GAME_IDS["block-puzzle"].toBytes()],
          settle_authority: [...Keypair.generate().publicKey.toBytes()],
          deploy_slot: new BN(10),
          entry: new BN(5_000_000),
          opened_at: new BN(100),
          deadline: new BN(200),
          deadline_abs: new BN(300),
          a: { player: [...opener.toBytes()], signer: [...Keypair.generate().publicKey.toBytes()], limit_from: new BN(0) },
          b: null,
          paired_at: new BN(0),
          tournament: new BN(1),
          stage: { Open: {} },
          kind: null,
        },
        listing_epoch: 1,
        payer: openerWallet, opponent: null,
      }),
    );

  it("names a fresh key in join_match on the Match's terms, and asks for the table when the join went out without one", async () => {
    tableNeeded = true;
    await putMatch(9n);
    const key = matchKeyOf({ opener: opener.toBase58(), n: 9n });
    await joinEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 5, key, private: true });
    const seat = (await manager.find(key, walletKp.publicKey))!;
    const ix = sent.at(-1)!.ixs[0];
    expect(ix.keys[seatAt("join_match")].pubkey.equals(seat.publicKey)).toBe(true);
    const a = args("join_match", ix);
    expect([BigInt(a.entry.toString()), a.private]).toEqual([5_000_000n, true]);
    expect(requestTable).toHaveBeenCalledTimes(1);
    const [signer, , match] = requestTable.mock.calls[0] as unknown as [ChainSigner, unknown, PublicKey];
    expect(signer.publicKey.equals(seat.publicKey)).toBe(true);
    expect(match.equals(matchPda(opener, 9n))).toBe(true);
  });

  it("does not ask for a table when the join carried its own, and refuses a Match that does not exist", async () => {
    await putMatch(10n);
    await joinEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 5, key: matchKeyOf({ opener: opener.toBase58(), n: 10n }), private: true });
    expect(requestTable).not.toHaveBeenCalled();
    await expect(joinEntry({ signer: wallet, getToken: async () => null, game: "block-puzzle", entry: 5, key: matchKeyOf({ opener: opener.toBase58(), n: 11n }), private: true })).rejects.toThrow("This Match does not exist.");
  });
});
