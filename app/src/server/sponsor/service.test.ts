import { createHmac } from "node:crypto";
import { MemoryPresenceStore } from "../presence/lease";
import { Assigner, MemoryLeaseStore, MemoryTablePool, START_WINDOW_MS } from "./assign";
import { GAME_IDS } from "@/lib/chain/games";
import { CORE_WINDOW_SECS, TABLE_WAIT_SECS } from "@/lib/chain/match-status";
import { coreIx, rawTx } from "../open-match/test-tx";
import { Keypair, PublicKey, SystemProgram, VersionedMessage, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { accountData, accountPda, buyIxs, cashOutIx, closeIx, config, configData, createAccountIx, ENTRY, GEMA, gameStepIx, joinMatchIx, key, matchData, openMatchIx, openTournament, T7_END, toIx } from "./fixtures";
import { DEFAULT_LIMITS, type Limits } from "./policy";
import { CORE_ID, type Ix } from "./rules";
import { DemoHttpError } from "../request-auth";
import { BUILD_TTL_MS, SELF_CONFIRM_TTL_MS, SendFailed, Sponsor, type ChainReads, type Schedule, type SponsorDeps, type WireIx } from "./service";
import { MemoryUsageStore } from "./store";
import { ChainTransactionFailed } from "./chain-send";
import { matchPda, pairPda, protectionsPda, shardOf, shardPda, tournamentPda, txpRecordPda, configPda } from "@/lib/chain/core/pdas";
import { AWAY_BYTES } from "@/lib/chain/away-plan";
import { mayPayYourself } from "@/lib/chain/entry";
import { SponsorError } from "@/lib/chain/sponsor-client";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, ataOf } from "@/lib/chain/core/token";
import { setProfileIx } from "@/lib/identity/chain";
import { TRADING_DUEL_PROGRAM_ID } from "@/games/trading-duel/chain";

const SOL = 1_000_000_000n;
const wire = (ixs: Ix[]): { ixs: WireIx[] } => ({
  ixs: ixs.map((i) => ({ program: i.programId.toBase58(), keys: i.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), signer: k.isSigner, writable: k.isWritable })), data: Buffer.from(i.data).toString("base64") })),
});

/** The last block that can hold a transaction the rig builds. */
const LAST_VALID = 1_000;
const epochAt = (blockHeight: number, absoluteSlot: number) => ({ epoch: 1, slotIndex: 1, slotsInEpoch: 432_000, absoluteSlot, blockHeight });

async function setup(over: { balance?: bigint; limits?: Partial<Limits>; paused?: boolean; gemas?: bigint; noAccount?: boolean; sendFails?: boolean; invite?: { redeemed: boolean }; noConfig?: boolean; latest?: bigint; game?: PublicKey; /** What the 18+ record says; confirmed unless a test says otherwise. */ age?: "missing" | "unreadable" } = {}) {
  const relayer = Keypair.generate();
  const player = Keypair.generate();
  const game = over.game ?? new PublicKey("5WVV5k7ZrLP4LQ6mTpToLppF41cq2kasmW2bTnXVo7dj");
  const sent: VersionedTransaction[] = [];
  const inviteKey = Keypair.generate();
  let balance = over.balance ?? 10n * SOL;
  const accounts = new Map<string, { owner: PublicKey; data: Uint8Array }>();
  const put = (k: PublicKey, data: Uint8Array) => accounts.set(k.toBase58(), { owner: CORE_ID, data });
  if (!over.noConfig) put(configPda(), await configData({ ...config, latestTournament: over.latest ?? config.latestTournament }));
  if (!over.noAccount) put(accountPda(player.publicKey), await accountData(over.gemas ?? 50n * GEMA, player.publicKey));
  const chain: ChainReads = {
    getTransaction: async (signature) => {
      const tx = sent.find((t) => bs58.encode(t.signatures[0]) === signature);
      if (!tx) return null;
      return { transaction: { message: tx.message, signatures: [signature] }, meta: { err: null, fee: 5000, preBalances: tx.message.staticAccountKeys.map(() => 1), postBalances: tx.message.staticAccountKeys.map(() => 0) }, slot: 1, blockTime: 1, version: 0 };
    },
    balance: async () => balance,
    rent: async (bytes) => BigInt(bytes + 128) * 6960n,
    account: async (k) => accounts.get(k.toBase58()) ?? null,
    accountsTogether: async (keys) => keys.map((k) => accounts.get(k.toBase58()) ?? null),
    accounts: async (keys) => keys.map((k) => accounts.get(k.toBase58()) ?? null),
    latestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: LAST_VALID }),
    getEpochInfo: async () => epochAt(LAST_VALID, 5_000),
    getSignatureStatuses: async ([signature]) => ({ context: { slot: 5_000 }, value: [sent.some((t) => bs58.encode(t.signatures[0]) === signature) ? { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" as const } : null] }),
    // The relayer pays the fee and the receipt's rent, which is what a Game step is meant to cost.
    simulate: async () => ({ err: null, lamports: balance - 5_000n - 400n - BigInt(123 + 128) * 6960n }),
    send: async (raw) => {
      if (over.sendFails) throw new ChainTransactionFailed("custom program error 0x1");
      sent.push(VersionedTransaction.deserialize(raw));
      return "sig" + sent.length;
    },
  };
  const presence = new MemoryPresenceStore();
  const deps: SponsorDeps & { store: MemoryUsageStore } = {
    relayer,
    macKey: Buffer.from("test-mac-key"),
    store: new MemoryUsageStore(),
    limits: { ...DEFAULT_LIMITS, ...over.limits },
    chain,
    isListed: async (p) => p.equals(game),
    lookupTables: async () => [],
    paused: async () => !!over.paused,
    alertLowBalance: async () => undefined,
    lowBalance: 1n * SOL,
    invite: over.invite ? { key: inviteKey, redeemed: async () => over.invite!.redeemed } : undefined,
    alertOnboarding: async () => undefined,
    ageConfirmed: async (authority) => {
      if (over.age === "unreadable") throw new Error("Age read failed: timeout");
      return over.age !== "missing" && authority === player.publicKey.toBase58();
    },
    now: () => 1_000_000,
    presence,
  };
  return { presence, accounts, put, sponsor: new Sponsor(deps), deps, relayer, player, game, sent, inviteKey, r: relayer.publicKey, p: player.publicKey, setBalance: (b: bigint) => (balance = b) };
}
type Rig = Awaited<ReturnType<typeof setup>>;
/** An opener whose page stays open: every Match reads as touched just now. */
const openerStays = (deps: SponsorDeps): SponsorDeps["presence"] => ({ rows: async (keys) => keys.map((k) => ({ match_key: k, seen_at: new Date(deps.now()).toISOString() })) });

/** The wallet's part: deserialise the message we built, sign it with the given keys when they are required signers. */
function signed(built: { message: string }, ...keys: Keypair[]): string {
  const message = VersionedMessage.deserialize(Buffer.from(built.message, "base64"));
  const tx = new VersionedTransaction(message);
  const required = message.staticAccountKeys.slice(1, message.header.numRequiredSignatures);
  tx.sign(keys.filter((k) => required.some((r) => r.equals(k.publicKey))));
  return Buffer.from(tx.serialize()).toString("base64");
}
const build = (s: Rig, ixs: Ix[], sub: string | null = null, auth?: Parameters<Sponsor["build"]>[3]) => s.sponsor.build(s.p, wire(ixs), sub, auth);
const refusedWith = (promise: Promise<unknown>, code: string) => expect(promise).rejects.toMatchObject({ code });

describe("an entry", () => {
  it("is built by the server, signed by the wallet and seat key, then by the relayer, and sent", async () => {
    const s = await setup();
    const seat = Keypair.generate();
    const built = await build(s, [openMatchIx(s.r, s.p, s.game, { seat: seat.publicKey })]);
    expect(built.class).toBe("admission");
    const { signature } = await s.sponsor.submit(signed(built, s.player, seat), built.meta, built.mac);
    expect(signature).toBe("sig1");
    const tx = s.sent[0];
    const bytes = tx.message.serialize();
    expect(tx.message.staticAccountKeys[0].equals(s.r)).toBe(true);
    expect(nacl.sign.detached.verify(bytes, tx.signatures[0], s.r.toBytes())).toBe(true);
    for (const signer of [s.player, seat]) {
      const i = tx.message.staticAccountKeys.findIndex((k) => k.equals(signer.publicKey));
      expect(nacl.sign.detached.verify(bytes, tx.signatures[i], signer.publicKey.toBytes())).toBe(true);
    }
  });
  it("is refused for an Account that holds less than the entry, and passes with exactly the entry", async () => {
    const low = await setup({ gemas: ENTRY - 1n });
    await refusedWith(build(low, [openMatchIx(low.r, low.p, low.game)]), "no-gemas");
    const exact = await setup({ gemas: ENTRY });
    await expect(build(exact, [openMatchIx(exact.r, exact.p, exact.game)])).resolves.toMatchObject({ class: "admission" });
  });
  it("is refused for a wallet without an Account", async () => {
    const s = await setup({ noAccount: true });
    await refusedWith(build(s, [openMatchIx(s.r, s.p, s.game)]), "no-gemas");
  });
  it("is refused when the Player did not sign for themselves, or enters with another Account", async () => {
    const s = await setup();
    await refusedWith(build(s, [openMatchIx(s.r, Keypair.generate().publicKey, s.game)]), "bad-signer");
  });
  it("is refused for a Game the server does not list: core would refuse it and the relayer would pay for nothing", async () => {
    const s = await setup();
    await refusedWith(build(s, [openMatchIx(s.r, s.p, key())]), "unknown-game");
    await refusedWith(build(s, [joinMatchIx(s.r, s.p, key())]), "unknown-game");
  });
  it("for a Game whose record is behind its program: the refresh is sent and confirmed on its own, then the entry is built", async () => {
    const s = await setup();
    let behind = true;
    const recorded: string[] = [];
    s.deps.isListed = async (p) => p.equals(s.game) && !behind;
    s.deps.build = { behind: async (p) => p.equals(s.game) && behind, record: async (p) => (recorded.push(p.toBase58()), void (behind = false)) };
    const built = await build(s, [openMatchIx(s.r, s.p, s.game)]);
    expect(built.class).toBe("admission");
    expect(recorded).toEqual([s.game.toBase58()]);
    // the message the Player signs carries the entry only: a refresh bundled with it would be rolled back when it fails
    const message = VersionedMessage.deserialize(Buffer.from(built.message, "base64"));
    const core = message.compiledInstructions.filter((i) => message.staticAccountKeys[i.programIdIndex].equals(CORE_ID));
    expect(core).toHaveLength(1);
    await build(s, [openMatchIx(s.r, s.p, s.game, { n: 2n })]);
    expect(recorded).toHaveLength(1);
  });
  it("after an upgrade is recorded the Game is not listed; while the refresh cannot go through the Player is told to wait", async () => {
    const upgraded = await setup();
    let behind = true;
    upgraded.deps.isListed = async () => false;
    upgraded.deps.build = { behind: async () => behind, record: async () => void (behind = false) };
    await refusedWith(build(upgraded, [openMatchIx(upgraded.r, upgraded.p, upgraded.game)]), "unknown-game");
    const stuck = await setup();
    stuck.deps.isListed = async () => false;
    stuck.deps.build = { behind: async () => true, record: async () => { throw new Error("ProgramTooLarge"); } };
    const e = await build(stuck, [openMatchIx(stuck.r, stuck.p, stuck.game)]).catch((x) => x);
    expect([e.status, e.code]).toEqual([503, "game-updating"]);
  });
  it("a program that is not a registered Game is never refreshed", async () => {
    const s = await setup();
    const recorded: string[] = [];
    s.deps.build = { behind: async () => false, record: async (p) => void recorded.push(p.toBase58()) };
    await refusedWith(build(s, [openMatchIx(s.r, s.p, key())]), "unknown-game");
    expect(recorded).toEqual([]);
  });
  it("a join must be for an open Match and name the pair counter its opener and Account give", async () => {
    const s = await setup();
    const opener = accountPda(key());
    const join = joinMatchIx(s.r, s.p, s.game, { opener, n: 2n });
    await refusedWith(build(s, [join]), "bad-account");
    s.put(matchPda(opener, 2n), await matchData({ opener, n: 2n, game: s.game }));
    await expect(build(s, [join])).resolves.toMatchObject({ class: "admission" });
  });
  it("a join of a Challenge sent to another Player is refused before the relayer pays for it", async () => {
    const s = await setup();
    const opener = accountPda(key());
    const join = joinMatchIx(s.r, s.p, s.game, { opener, n: 2n, private: true });
    s.put(matchPda(opener, 2n), await matchData({ opener, n: 2n, game: s.game, private: true, opponent: accountPda(key()) }));
    await refusedWith(build(s, [join]), "not-invited");
    s.put(matchPda(opener, 2n), await matchData({ opener, n: 2n, game: s.game, private: true, opponent: accountPda(s.p) }));
    await expect(build(s, [join])).resolves.toMatchObject({ class: "admission" });
  });
  it("a join names the opener's own Protections, and is refused while they say the opener is away", async () => {
    const s = await setup();
    const opener = accountPda(key());
    s.put(matchPda(opener, 2n), await matchData({ opener, n: 2n, game: s.game }));
    const join = joinMatchIx(s.r, s.p, s.game, { opener, n: 2n });
    const other = { ...join, keys: join.keys.map((k, i) => (i === join.keys.length - 1 ? { ...k, pubkey: protectionsPda(accountPda(key())) } : k)) };
    await refusedWith(build(s, [other]), "bad-account");
    // Protections of an opener on a Break until after the test's clock (1,000 s)
    const away = Buffer.alloc(AWAY_BYTES);
    away.writeBigInt64LE(2_000n, AWAY_BYTES - 16);
    s.put(protectionsPda(opener), away);
    await refusedWith(build(s, [join]), "opener-away");
    away.writeBigInt64LE(999n, AWAY_BYTES - 16);
    await expect(build(s, [join])).resolves.toMatchObject({ class: "admission" });
  });
  it("pays to join a Trading Duel on SOL only: an old ETH or HYPE Match is refused", async () => {
    const s = await setup({ game: TRADING_DUEL_PROGRAM_ID });
    for (const [n, asset] of [[2n, 1], [3n, 2]] as const) {
      const opener = accountPda(key());
      s.put(matchPda(opener, n), await matchData({ opener, n, game: s.game, asset }));
      await refusedWith(build(s, [joinMatchIx(s.r, s.p, s.game, { opener, n })]), "bad-asset");
    }
    const opener = accountPda(key());
    s.put(matchPda(opener, 4n), await matchData({ opener, n: 4n, game: s.game, asset: 0 }));
    await expect(build(s, [joinMatchIx(s.r, s.p, s.game, { opener, n: 4n })])).resolves.toMatchObject({ class: "admission" });
  });
  it("asks for no table for a joined Trading Duel on ETH or HYPE: the chain assigns SOL only", async () => {
    const s = await setup({ game: TRADING_DUEL_PROGRAM_ID });
    s.deps.now = () => (T7_END - CORE_WINDOW_SECS) * 1000;
    let asked = 0;
    s.deps.assigner = { assign: async () => (asked++, null), assignJoined: async () => (asked++, null) } as unknown as Assigner;
    const sides = { a: { player: accountPda(s.p), signer: s.p }, b: { player: accountPda(key()), signer: key() } };
    for (const [n, asset] of [[2n, 1], [3n, 2]] as const) {
      s.put(matchPda(sides.a.player, n), await matchData({ opener: sides.a.player, n, game: s.game, asset, ...sides }));
      await refusedWith(s.sponsor.buildTable(s.p, matchPda(sides.a.player, n)), "bad-request");
    }
    expect(asked).toBe(0);
    s.put(matchPda(sides.a.player, 4n), await matchData({ opener: sides.a.player, n: 4n, game: s.game, asset: 0, ...sides }));
    await refusedWith(s.sponsor.buildTable(s.p, matchPda(sides.a.player, 4n)), "no-table");
    expect(asked).toBe(1);
  });
  it("gives a joined Match no table while its opener's page is gone, so nobody can beat an empty seat", async () => {
    const s = await setup();
    const now = (T7_END - CORE_WINDOW_SECS) * 1000;
    s.deps.now = () => now;
    let asked = 0;
    s.deps.assigner = { assign: async () => (asked++, null), assignJoined: async () => (asked++, null) } as unknown as Assigner;
    const opener = { player: accountPda(key()), signer: key() };
    const joined = (n: bigint) => matchData({ opener: opener.player, n, game: s.game, a: opener, b: { player: accountPda(s.p), signer: s.p } });
    const seen = (n: number, agoMs: number) => s.presence.touch(`${opener.player.toBase58()}-${n}`, new Date(now - agoMs).toISOString());
    s.put(matchPda(opener.player, 2n), await joined(2n));
    // The joiner asks: the opener never touched the Match, then last did so a minute ago.
    await refusedWith(s.sponsor.buildTable(s.p, matchPda(opener.player, 2n)), "opener-absent");
    await seen(2, 60_000);
    await refusedWith(s.sponsor.buildTable(s.p, matchPda(opener.player, 2n)), "opener-absent");
    expect(asked).toBe(0);
    // The opener is back on the page.
    await seen(2, 5_000);
    await refusedWith(s.sponsor.buildTable(s.p, matchPda(opener.player, 2n)), "no-table");
    expect(asked).toBe(1);
    // A join in flight: it travels without a table while the opener is away.
    s.put(matchPda(opener.player, 3n), await matchData({ opener: opener.player, n: 3n, game: s.game }));
    await expect(build(s, [joinMatchIx(s.r, s.p, s.game, { opener: opener.player, n: 3n })])).resolves.toMatchObject({ table: true });
    expect(asked).toBe(1);
    await seen(3, 5_000);
    await build(s, [joinMatchIx(s.r, s.p, s.game, { opener: opener.player, n: 3n })]);
    expect(asked).toBe(2);
  });
  it("holds a completion reserve until the Match's address is gone and its opener's counter is past it", async () => {
    const s = await setup();
    const seat = Keypair.generate();
    const open = openMatchIx(s.r, s.p, s.game, { n: 1n, seat: seat.publicKey });
    const built = await build(s, [open]);
    await s.sponsor.submit(signed(built, s.player, seat), built.meta, built.mac);
    expect(await s.deps.store.held()).toBe(DEFAULT_LIMITS.completionReserve);
  });
  it("frees the hold of a closed Match before it refuses a tight float, at build and at submit", async () => {
    const s = await setup();
    const seat = Keypair.generate();
    const entry = (n: bigint) => build(s, [openMatchIx(s.r, s.p, s.game, { n, seat: seat.publicKey })]);
    let now = s.deps.now();
    s.deps.now = () => now;
    const pages = vi.spyOn(s.deps.store, "closurePage");
    const close = async (nextMatch: bigint) => s.put(accountPda(s.p), await accountData(50n * GEMA, s.p, nextMatch));
    const first = await entry(1n);
    await s.sponsor.submit(signed(first, s.player, seat), first.meta, first.mac);
    const reserve = DEFAULT_LIMITS.completionReserve;
    expect(await s.deps.store.held()).toBe(reserve);
    const { fronted } = JSON.parse(first.meta) as { fronted: string };
    // Room for one more entry only once Match 1's reserve is given back.
    const tight = DEFAULT_LIMITS.floor + BigInt(fronted) + reserve + reserve / 2n;

    // Build: Match 1 still open, so the entry does not fit; once it is closed its reserve is freed and the entry fits.
    s.setBalance(tight);
    await refusedWith(entry(2n), "sponsor-paused");
    await close(2n);
    await refusedWith(entry(2n), "sponsor-paused");
    expect(pages).toHaveBeenCalledTimes(1);
    now += 10_000;
    const second = await entry(2n);
    expect(await s.deps.store.held()).toBe(0n);
    // A fruitless walk over the empty store must not mask the new hold from submit.
    s.setBalance(0n);
    await refusedWith(entry(3n), "sponsor-paused");
    expect(pages).toHaveBeenCalledTimes(3);
    s.setBalance(tight);
    await s.sponsor.submit(signed(second, s.player, seat), second.meta, second.mac);
    expect(await s.deps.store.held()).toBe(reserve);

    // Submit: built while the float was wide, sent once Match 2 closed and the float is tight.
    s.setBalance(10n * SOL);
    const third = await entry(3n);
    s.setBalance(tight);
    await close(3n);
    await s.sponsor.submit(signed(third, s.player, seat), third.meta, third.mac);
    expect(pages).toHaveBeenCalledTimes(4);
    expect(s.sent).toHaveLength(3);
    expect(await s.deps.store.held()).toBe(reserve);
  });
  it("weighs the admission again on a fresh balance after releasing: a spend during the release still refuses", async () => {
    const s = await setup();
    const seat = Keypair.generate();
    const entry = (n: bigint) => build(s, [openMatchIx(s.r, s.p, s.game, { n, seat: seat.publicKey })]);
    const first = await entry(1n);
    await s.sponsor.submit(signed(first, s.player, seat), first.meta, first.mac);
    const reserve = DEFAULT_LIMITS.completionReserve;
    const { fronted } = JSON.parse(first.meta) as { fronted: string };
    const tight = DEFAULT_LIMITS.floor + BigInt(fronted) + reserve + reserve / 2n;
    s.put(accountPda(s.p), await accountData(50n * GEMA, s.p, 2n));
    s.setBalance(tight);
    const read = s.deps.chain.accountsTogether!;
    // Another Player's transaction spends while the closed Match is being proved.
    s.deps.chain.accountsTogether = async (keys) => {
      s.setBalance(tight - reserve);
      return read(keys);
    };
    await refusedWith(entry(2n), "sponsor-paused");
    expect(await s.deps.store.held()).toBe(0n);
  });
  it("the Gemas are read from the chain at build time: a spent Account stops a second entry", async () => {
    const s = await setup();
    await expect(build(s, [openMatchIx(s.r, s.p, s.game)])).resolves.toBeTruthy();
    s.put(accountPda(s.p), await accountData(0n, s.p));
    await refusedWith(build(s, [openMatchIx(s.r, s.p, s.game)]), "no-gemas");
  });
});

describe("entries closed for a release", () => {
  it("no entry is built, sponsored or self-paid, and the refusal is not one the Player may pay around; the rest still works", async () => {
    const s = await setup();
    s.deps.closed = () => true;
    expect((await s.sponsor.status()).closed).toBe(true);
    const e = await build(s, [openMatchIx(s.r, s.p, s.game)]).catch((x) => x);
    expect([e.status, e.code]).toEqual([503, "entries-closed"]);
    expect(mayPayYourself(new SponsorError(e.message, e.code, e.status))).toBe(false);
    await refusedWith(s.sponsor.buildSelfPaid(s.p, wire([joinMatchIx(s.p, s.p, s.game)])), "entries-closed");
    await expect(build(s, buyIxs(s.r, s.p))).resolves.toMatchObject({ class: "admission" });
    s.deps.closed = () => false;
    expect((await s.sponsor.status()).closed).toBe(false);
    await expect(build(s, [openMatchIx(s.r, s.p, s.game)])).resolves.toMatchObject({ class: "admission" });
  });
});

describe("the 18+ confirmation", () => {
  const purchases = (s: Rig) => ({ purchase: buyIxs(s.r, s.p), "purchase that opens the next Tournament": buyIxs(s.r, s.p, { now: T7_END + 5 }) });
  async function entries(s: Rig) {
    const opener = accountPda(key());
    const me = accountPda(s.p);
    s.put(matchPda(opener, 2n), await matchData({ opener, n: 2n, game: s.game }));
    s.put(matchPda(opener, 3n), await matchData({ opener, n: 3n, game: s.game, private: true, opponent: me }));
    return {
      "Queue open": [openMatchIx(s.r, s.p, s.game)],
      "Queue join": [joinMatchIx(s.r, s.p, s.game, { opener, n: 2n })],
      "Challenge open": [openMatchIx(s.r, s.p, s.game, { private: true })],
      "Challenge join": [joinMatchIx(s.r, s.p, s.game, { opener, n: 3n, private: true })],
    };
  }
  const refusal = async (promise: Promise<unknown>) => {
    const e = await promise.then(() => null, (x) => x);
    return e && [e.status, e.code, mayPayYourself(new SponsorError(e.message, e.code, e.status))];
  };

  it("without a stored one, no entry and no purchase is built, and the refusal is not one to pay around", async () => {
    const s = await setup({ age: "missing" });
    for (const [name, ixs] of Object.entries({ ...purchases(s), ...(await entries(s)) })) expect([name, await refusal(build(s, ixs))]).toEqual([name, [403, "age-required", false]]);
    const fresh = await setup({ age: "missing", noAccount: true });
    expect(await refusal(build(fresh, [createAccountIx(fresh.r, fresh.p), ...buyIxs(fresh.r, fresh.p)]))).toEqual([403, "age-required", false]);
  });

  it("is asked for on the login-only request too, and before a pause sends the Player to their own SOL", async () => {
    const s = await setup({ age: "missing", paused: true });
    expect(await refusal(build(s, [openMatchIx(s.r, s.p, s.game)], "user-1", { kind: "token" }))).toEqual([403, "age-required", false]);
    expect(await refusal(build(s, buyIxs(s.r, s.p)))).toEqual([403, "age-required", false]);
  });

  it("with a stored one, every entry and purchase is built", async () => {
    const s = await setup();
    for (const ixs of Object.values({ ...purchases(s), ...(await entries(s)) })) await expect(build(s, ixs)).resolves.toMatchObject({ class: "admission" });
  });

  it("when it cannot be read, nothing is built either and the Player is told to try again, not asked again", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const s = await setup({ age: "unreadable" });
    for (const [name, ixs] of Object.entries({ ...purchases(s), ...(await entries(s)) })) expect([name, await refusal(build(s, ixs))]).toEqual([name, [503, "age-unread", false]]);
    await expect(build(s, buyIxs(s.r, s.p))).rejects.toThrow(/Try again/);
    log.mockRestore();
  });

  for (const age of ["missing", "unreadable"] as const) {
    it(`${age}: a new Account, a profile, cancelling, finishing, refunds, closing and cashing out stay open`, async () => {
      const fresh = await setup({ age, noAccount: true });
      await expect(build(fresh, [createAccountIx(fresh.r, fresh.p)])).resolves.toMatchObject({ class: "admission" });
      const s = await setup({ age });
      const me = accountPda(s.p);
      const [open, joined] = [matchPda(me, 1n), matchPda(me, 2n)];
      s.put(open, await matchData({ opener: me, game: s.game, a: { player: me, signer: key() } }));
      s.put(joined, await matchData({ opener: me, n: 2n, game: s.game, a: { player: me, signer: key() }, b: { player: accountPda(key()), signer: key() } }));
      const ways: Ix[][] = [
        [toIx(await setProfileIx(s.p, "Ana", { kind: "default" }, { payer: s.r, sponsored: true }))],
        [closeIx("refund_match", s.r, open)],
        [gameStepIx(s.game, "finalize", joined, s.r)],
        [gameStepIx(s.game, "refund_untabled", joined, s.r)],
        [closeIx("close_match", s.r, joined)],
        cashOutIx(s.r, s.p, { withAccount: false }),
      ];
      for (const ixs of ways) {
        const built = await build(s, ixs);
        await expect(s.sponsor.submit(signed(built, s.player), built.meta, built.mac)).resolves.toMatchObject({ signature: expect.any(String) });
      }
    });
  }
});

describe("entries closed between the build and the send", () => {
  it("an entry built while open is refused when it is submitted after the switch, and nothing reaches the chain", async () => {
    const s = await setup();
    const seat = Keypair.generate();
    const built = await build(s, [openMatchIx(s.r, s.p, s.game, { seat: seat.publicKey })]);
    s.deps.closed = () => true;
    const e = await s.sponsor.submit(signed(built, s.player, seat), built.meta, built.mac).catch((x) => x);
    expect([e.status, e.code]).toEqual([503, "entries-closed"]);
    expect(mayPayYourself(new SponsorError(e.message, e.code, e.status))).toBe(false);
    expect(s.sent).toHaveLength(0);
    expect(await s.deps.store.held()).toBe(0n);
    // the same signed transaction goes through once entries reopen inside its lifetime
    s.deps.closed = () => false;
    await s.sponsor.submit(signed(built, s.player, seat), built.meta, built.mac);
    expect(s.sent).toHaveLength(1);
  });

  it("an exit built before the switch is still sent after it, and exits are still built", async () => {
    const s = await setup();
    const match = matchPda(accountPda(s.p), 1n);
    s.put(match, await matchData({ opener: accountPda(s.p), game: s.game, a: { player: accountPda(s.p), signer: key() } }));
    const exit = await build(s, [closeIx("close_match", s.r, match)]);
    s.deps.closed = () => true;
    await s.sponsor.submit(signed(exit, s.player), exit.meta, exit.mac);
    expect(s.sent).toHaveLength(1);
    await expect(build(s, [closeIx("close_match", s.r, match)])).resolves.toMatchObject({ class: "exit" });
  });
});

describe("purchases closed", () => {
  const refusal = async (promise: Promise<unknown>) => {
    const e = await promise.then(() => null, (x) => x);
    return e && [e.status, e.code, mayPayYourself(new SponsorError(e.message, e.code, e.status))];
  };
  const closedFor = [503, "purchases-closed", false];

  it("no purchase is built, whatever comes with it, and the refusal is not one the Player may pay around", async () => {
    const s = await setup();
    s.deps.purchasesClosed = () => true;
    expect(await refusal(build(s, buyIxs(s.r, s.p)))).toEqual(closedFor);
    expect(await refusal(build(s, buyIxs(s.r, s.p, { now: T7_END + 5 })))).toEqual(closedFor);
    const fresh = await setup({ noAccount: true });
    fresh.deps.purchasesClosed = () => true;
    expect(await refusal(build(fresh, [createAccountIx(fresh.r, fresh.p), ...buyIxs(fresh.r, fresh.p)]))).toEqual(closedFor);
    s.deps.purchasesClosed = () => false;
    await expect(build(s, buyIxs(s.r, s.p))).resolves.toMatchObject({ class: "admission" });
  });

  it("a paused sponsor does not hide it: the Player is not sent to their own SOL", async () => {
    const s = await setup({ paused: true });
    s.deps.purchasesClosed = () => true;
    expect(await refusal(build(s, buyIxs(s.r, s.p)))).toEqual(closedFor);
  });

  it("everything else goes on: a new Account, an entry, a cash-out, a refund, a close and a finish are built and sent", async () => {
    const fresh = await setup({ noAccount: true });
    fresh.deps.purchasesClosed = () => true;
    await expect(build(fresh, [createAccountIx(fresh.r, fresh.p)])).resolves.toMatchObject({ class: "admission" });
    const s = await setup();
    s.deps.purchasesClosed = () => true;
    await expect(build(s, [openMatchIx(s.r, s.p, s.game)])).resolves.toMatchObject({ class: "admission" });
    const me = accountPda(s.p);
    const [open, joined] = [matchPda(me, 1n), matchPda(me, 2n)];
    s.put(open, await matchData({ opener: me, game: s.game, a: { player: me, signer: key() } }));
    s.put(joined, await matchData({ opener: me, n: 2n, game: s.game, a: { player: me, signer: key() }, b: { player: accountPda(key()), signer: key() } }));
    for (const ixs of [cashOutIx(s.r, s.p, { withAccount: false }), [closeIx("refund_match", s.r, open)], [gameStepIx(s.game, "finalize", joined, s.r)], [closeIx("close_match", s.r, joined)]]) {
      const built = await build(s, ixs);
      await expect(s.sponsor.submit(signed(built, s.player), built.meta, built.mac)).resolves.toMatchObject({ signature: expect.any(String) });
    }
  });

  it("a purchase signed before the switch and submitted after it is refused, and nothing reaches the chain", async () => {
    const s = await setup();
    const built = await build(s, buyIxs(s.r, s.p));
    s.deps.purchasesClosed = () => true;
    expect(await refusal(s.sponsor.submit(signed(built, s.player), built.meta, built.mac))).toEqual(closedFor);
    expect(s.sent).toHaveLength(0);
    s.deps.purchasesClosed = () => false;
    await s.sponsor.submit(signed(built, s.player), built.meta, built.mac);
    expect(s.sent).toHaveLength(1);
  });

  it("a purchase sent before the switch is never called refused when its request arrives twice", async () => {
    const s = await setup();
    const built = await build(s, buyIxs(s.r, s.p));
    await s.sponsor.submit(signed(built, s.player), built.meta, built.mac);
    s.deps.purchasesClosed = () => true;
    await expect(s.sponsor.submit(signed(built, s.player), built.meta, built.mac)).resolves.toMatchObject({ signature: expect.any(String) });
    expect(new Set(s.sent.map((t) => bs58.encode(t.signatures[0]))).size).toBe(1);
  });

  it("while the store is down: a purchase is known to be unsent with the switch off, so the wallet can pay at once, and unknown with it on", async () => {
    const s = await setup();
    const built = await build(s, buyIxs(s.r, s.p));
    const down = async () => Promise.reject(new Error("database gone"));
    Object.assign(s.deps.store, { used: down, take: down, admit: down });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const submit = () => s.sponsor.submit(signed(built, s.player), built.meta, built.mac).catch((e: unknown) => e);
    expect(await submit()).toMatchObject({ status: 500, code: "error" });
    s.deps.purchasesClosed = () => true;
    const e = await submit();
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(DemoHttpError);
    expect(s.sent).toHaveLength(0);
    log.mockRestore();
  });

  it("a cash-out signed before the switch is still sent after it", async () => {
    const s = await setup();
    const built = await build(s, cashOutIx(s.r, s.p, { withAccount: false }));
    s.deps.purchasesClosed = () => true;
    await expect(s.sponsor.submit(signed(built, s.player), built.meta, built.mac)).resolves.toMatchObject({ signature: expect.any(String) });
  });
});

describe("pause and limits", () => {
  it("paused: every way to get money out is still built and sent, on the relayer's SOL", async () => {
    const s = await setup({ paused: true });
    const me = accountPda(s.p);
    const [open, joined] = [matchPda(me, 1n), matchPda(me, 2n)];
    s.put(open, await matchData({ opener: me, game: s.game, a: { player: me, signer: key() } }));
    s.put(joined, await matchData({ opener: me, n: 2n, game: s.game, a: { player: me, signer: key() }, b: { player: accountPda(key()), signer: key() } }));
    s.deps.chain.simulate = async () => ({ err: null, lamports: 10n * SOL - 5_000n });
    const ways: Record<string, Ix[]> = {
      "a cash-out": cashOutIx(s.r, s.p, { withAccount: false }),
      "a cash-out that makes the USDC account": cashOutIx(s.r, s.p),
      "a cancelled Match": [closeIx("refund_match", s.r, open)],
      "a saved result": [gameStepIx(s.game, "finalize", joined, s.r)],
      "a refund of a Match that got no table": [gameStepIx(s.game, "refund_untabled", joined, s.r)],
      "a closed Assignment": [gameStepIx(s.game, "close_assignment", joined, s.r)],
      "a closed Match": [closeIx("close_match", s.r, joined)],
    };
    for (const [name, ixs] of Object.entries(ways)) {
      const built = await build(s, ixs);
      expect(built.class, name).toBe("exit");
      await expect(s.sponsor.submit(signed(built, s.player), built.meta, built.mac), name).resolves.toMatchObject({ signature: expect.any(String) });
    }
    expect(s.sent).toHaveLength(Object.keys(ways).length);
  });
  it("paused: everything else is refused, and the Player may pay for it", async () => {
    const s = await setup({ paused: true });
    const fresh = await setup({ paused: true, noAccount: true });
    const name = toIx(await setProfileIx(s.p, "Ana", { kind: "default" }, { payer: s.r, sponsored: true }));
    for (const ixs of [[openMatchIx(s.r, s.p, s.game)], buyIxs(s.r, s.p), [name]]) await refusedWith(build(s, ixs), "sponsor-paused");
    await refusedWith(build(fresh, [createAccountIx(fresh.r, fresh.p)]), "sponsor-paused");
  });
  it("built just before the pause: an entry, a purchase, a profile and a new Account are not sent during it, an exit is", async () => {
    const s = await setup();
    const fresh = await setup({ noAccount: true });
    const name = toIx(await setProfileIx(s.p, "Ana", { kind: "default" }, { payer: s.r, sponsored: true }));
    const seat = Keypair.generate();
    const before = [];
    for (const ixs of [[openMatchIx(s.r, s.p, s.game, { seat: seat.publicKey })], buyIxs(s.r, s.p), [name]]) before.push({ s, built: await build(s, ixs) });
    before.push({ s: fresh, built: await build(fresh, [createAccountIx(fresh.r, fresh.p)]) });
    const cash = await build(s, cashOutIx(s.r, s.p));
    s.deps.paused = fresh.deps.paused = async () => true;
    for (const { s: at, built } of before) await refusedWith(at.sponsor.submit(signed(built, at.player, seat), built.meta, built.mac), "sponsor-paused");
    expect([...s.sent, ...fresh.sent]).toHaveLength(0);
    await s.sponsor.submit(signed(cash, s.player), cash.meta, cash.mac);
    expect(s.sent).toHaveLength(1);
  });
  it("a pause that cannot be read at the send refuses what is not an exit, and says that nothing was sent", async () => {
    const s = await setup();
    const [buy, cash] = [await build(s, buyIxs(s.r, s.p)), await build(s, cashOutIx(s.r, s.p))];
    s.deps.paused = async () => Promise.reject(new Error("fetch failed"));
    await refusedWith(s.sponsor.submit(signed(buy, s.player), buy.meta, buy.mac), "sponsor-paused");
    expect(s.sent).toHaveLength(0);
    await s.sponsor.submit(signed(cash, s.player), cash.meta, cash.mac);
    expect(s.sent).toHaveLength(1);
  });
  it("sent before the pause: its request arriving twice is not told that nothing was sent", async () => {
    const s = await setup();
    const built = await build(s, buyIxs(s.r, s.p));
    await s.sponsor.submit(signed(built, s.player), built.meta, built.mac);
    s.deps.paused = async () => true;
    await expect(s.sponsor.submit(signed(built, s.player), built.meta, built.mac)).resolves.toMatchObject({ signature: expect.any(String) });
  });
  it("paused: the limits on exits stay: too many failures, and SOL that does not cover the fee", async () => {
    const s = await setup({ paused: true, sendFails: true, limits: { failuresPerDay: 1, exitFailuresPerDay: 1 } });
    const built = await build(s, cashOutIx(s.r, s.p, { withAccount: false }));
    await refusedWith(s.sponsor.submit(signed(built, s.player), built.meta, built.mac), "chain");
    await refusedWith(build(s, cashOutIx(s.r, s.p, { withAccount: false })), "too-many-failures");
    const empty = await setup({ paused: true, balance: 0n });
    await refusedWith(build(empty, cashOutIx(empty.r, empty.p, { withAccount: false })), "sponsor-empty");
  });
  it("a balance that only covers the floor refuses admissions but not an exit", async () => {
    const match = matchPda(accountPda(key()), 1n);
    const s = await setup({ balance: DEFAULT_LIMITS.floor + 1_000n });
    await refusedWith(build(s, [openMatchIx(s.r, s.p, s.game)]), "sponsor-paused");
    s.put(match, await matchData({ opener: accountPda(s.p), game: s.game, a: { player: accountPda(s.p), signer: key() } }));
    await expect(build(s, [closeIx("close_match", s.r, match)])).resolves.toMatchObject({ class: "exit" });
  });
  it("builds per Account per day are limited, admissions and exits counted apart", async () => {
    const s = await setup({ limits: { admissionBuildsPerDay: 2, buildsPerDay: 1 } });
    await build(s, [openMatchIx(s.r, s.p, s.game)]);
    await build(s, [openMatchIx(s.r, s.p, s.game)]);
    await refusedWith(build(s, [openMatchIx(s.r, s.p, s.game)]), "account-limit");
    const match = matchPda(accountPda(s.p), 1n);
    s.put(match, await matchData({ opener: accountPda(s.p), game: s.game, a: { player: accountPda(s.p), signer: key() } }));
    await build(s, [closeIx("close_match", s.r, match)]);
    await refusedWith(build(s, [closeIx("close_match", s.r, match)]), "account-limit");
  });
  it("a failed send is counted, and failures stop the Player's exits for the day", async () => {
    const s = await setup({ sendFails: true, limits: { failuresPerDay: 3, exitFailuresPerDay: 3 } });
    const matches = [1n, 2n, 3n, 4n].map((n) => matchPda(accountPda(s.p), n));
    for (const m of matches) s.put(m, await matchData({ opener: accountPda(s.p), game: s.game, a: { player: accountPda(s.p), signer: key() } }));
    for (const m of matches.slice(0, 3)) {
      const b = await build(s, [closeIx("close_match", s.r, m)]);
      await expect(s.sponsor.submit(signed(b, s.player), b.meta, b.mac)).rejects.toMatchObject({ code: "chain" });
    }
    await refusedWith(build(s, [closeIx("close_match", s.r, matches[3])]), "too-many-failures");
    await refusedWith(build(s, [openMatchIx(s.r, s.p, s.game)]), "too-many-failures");
  });
});

describe("what counts against the day's free transactions", () => {
  const DAY = 24 * 3600 * 1000;
  /** The Player's count, the pair's and everyone's, as the store holds them. */
  const counts = async (s: Rig, pair?: PublicKey) => ({
    account: await s.deps.store.used(`acct:${s.p.toBase58()}`, DAY, s.deps.now()),
    global: await s.deps.store.used("global", DAY, s.deps.now()),
    ...(pair ? { pair: await s.deps.store.used(`pair:${pair.toBase58()}`, DAY, s.deps.now()) } : {}),
  });
  async function entry(s: Rig, n = 1n) {
    const seat = Keypair.generate();
    const built = await build(s, [openMatchIx(s.r, s.p, s.game, { n, seat: seat.publicKey })]);
    const tx = signed(built, s.player, seat);
    return { send: () => s.sponsor.submit(tx, built.meta, built.mac) };
  }

  it("an entry counts once, when it is sent", async () => {
    const s = await setup();
    const e = await entry(s);
    expect(await counts(s)).toEqual({ account: 0, global: 0 });
    await e.send();
    expect(await counts(s)).toEqual({ account: 1, global: 1 });
  });
  it("entries that are never sent use up nothing but the Player's own builds, which have their own limit", async () => {
    const s = await setup({ limits: { accountPerDay: 2, admissionBuildsPerDay: 5 } });
    for (let i = 1n; i <= 5n; i++) await entry(s, i);
    expect(await counts(s)).toEqual({ account: 0, global: 0 });
    await refusedWith(entry(s, 6n), "account-limit");
    // a purchase shares that limit, a finish does not
    await refusedWith(build(s, buyIxs(s.r, s.p)), "account-limit");
    const match = matchPda(accountPda(s.p), 1n);
    s.put(match, await matchData({ opener: accountPda(s.p), game: s.game, a: { player: accountPda(s.p), signer: key() } }));
    await expect(build(s, [closeIx("close_match", s.r, match)])).resolves.toMatchObject({ class: "exit" });
  });
  it("an entry the network refused before taking it is given back, and stays a failure", async () => {
    const s = await setup({ sendFails: true });
    const e = await entry(s);
    await refusedWith(e.send(), "chain");
    expect(await counts(s)).toEqual({ account: 0, global: 0 });
    expect(await s.deps.store.used(`fail:${s.p.toBase58()}`, DAY, s.deps.now())).toBe(1);
  });
  it("an entry that reached the chain and failed there stays counted: its fee was paid", async () => {
    const s = await setup();
    s.deps.chain.send = async () => {
      throw new ChainTransactionFailed("custom program error 0x1", false);
    };
    await refusedWith((await entry(s)).send(), "chain");
    expect(await counts(s)).toEqual({ account: 1, global: 1 });
  });
  it("an entry whose outcome is unknown stays counted: it may still land", async () => {
    const s = await setup();
    s.deps.chain.send = async () => {
      throw new Error("not confirmed in time");
    };
    await refusedWith((await entry(s)).send(), "chain");
    expect(await counts(s)).toEqual({ account: 1, global: 1 });
  });
  it("the same transaction sent twice, one after the other or at once, counts once", async () => {
    const s = await setup();
    const first = await entry(s, 1n);
    await first.send();
    await first.send();
    expect(await counts(s)).toEqual({ account: 1, global: 1 });
    const second = await entry(s, 2n);
    await Promise.all([second.send(), second.send()]);
    expect(await counts(s)).toEqual({ account: 2, global: 2 });
  });
  it("two entries at once for the last free transaction: one is sent, the other is refused and takes nothing", async () => {
    const s = await setup({ limits: { accountPerDay: 1 } });
    const [a, b] = [await entry(s, 1n), await entry(s, 2n)];
    const results = await Promise.allSettled([a.send(), b.send()]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { status: 429, code: "account-limit" } });
    expect(s.sent).toHaveLength(1);
    expect(await counts(s)).toEqual({ account: 1, global: 1 });
    // and the next build says so before the Player signs anything
    await refusedWith(entry(s, 3n), "account-limit");
  });
  it("a refused copy cannot free the count of the same transaction while another copy is on its way", async () => {
    const s = await setup();
    const e = await entry(s);
    let refuseFirst!: () => void;
    let sends = 0;
    s.deps.chain.send = () => {
      sends++;
      if (sends > 1) return Promise.resolve("sig");
      return new Promise((_, reject) => (refuseFirst = () => reject(new ChainTransactionFailed("custom program error 0x1"))));
    };
    const first = e.send();
    first.catch(() => undefined);
    await vi.waitFor(() => expect(sends).toBe(1));
    await e.send();
    refuseFirst();
    await refusedWith(first, "chain");
    expect(await counts(s)).toEqual({ account: 1, global: 1 });
  });
  it("a transaction whose count was given back is not sent again: it is built anew", async () => {
    const s = await setup();
    const e = await entry(s);
    const send = s.deps.chain.send;
    s.deps.chain.send = async () => {
      throw new ChainTransactionFailed("custom program error 0x1");
    };
    await refusedWith(e.send(), "chain");
    s.deps.chain.send = send;
    await refusedWith(e.send(), "rebuild");
    expect(s.sent).toHaveLength(0);
    await (await entry(s)).send();
    expect(await counts(s)).toEqual({ account: 1, global: 1 });
  });
  it("a join counts for the pair when it is sent", async () => {
    const s = await setup();
    const opener = accountPda(key());
    s.put(matchPda(opener, 2n), await matchData({ opener, n: 2n, game: s.game }));
    const seat = Keypair.generate();
    const join = joinMatchIx(s.r, s.p, s.game, { opener, n: 2n, seat: seat.publicKey });
    const pair = pairPda(opener, accountPda(s.p));
    const built = await build(s, [join]);
    expect(await counts(s, pair)).toEqual({ account: 0, global: 0, pair: 0 });
    await s.sponsor.submit(signed(built, s.player, seat), built.meta, built.mac);
    expect(await counts(s, pair)).toEqual({ account: 1, global: 1, pair: 1 });
  });
});

describe("what the page hears of a transaction it asked us to send", () => {
  async function purchase(s: Rig) {
    const built = await build(s, buyIxs(s.r, s.p));
    const tx = signed(built, s.player);
    return { tx, built, send: () => s.sponsor.submit(tx, built.meta, built.mac), ask: () => s.sponsor.outcome(tx, built.meta, built.mac) };
  }
  const failsWith = (s: Rig, e: Error) => (s.deps.chain.send = async () => Promise.reject(e));
  const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

  it("a send is called never sent only when the network refused it first and no other copy is on its way", async () => {
    for (const [e, unsent] of [
      [new ChainTransactionFailed("custom program error 0x1"), true],
      [new ChainTransactionFailed("custom program error 0x1", false), false],
      [new Error("not confirmed in time"), false],
      [new TypeError("fetch failed"), false],
    ] as const) {
      const s = await setup();
      failsWith(s, e);
      expect(await failure((await purchase(s)).send()), e.message).toMatchObject({ code: "chain", unsent });
    }
    const s = await setup();
    const p = await purchase(s);
    let refuse!: () => void;
    s.deps.chain.send = () => new Promise((_, reject) => (refuse = () => reject(new ChainTransactionFailed("custom program error 0x1"))));
    const first = failure(p.send());
    await vi.waitFor(() => expect(refuse).toBeDefined());
    s.deps.chain.send = async () => Promise.reject(new Error("not confirmed in time"));
    await failure(p.send());
    refuse();
    expect(await first).toBeInstanceOf(SendFailed);
    expect(await first).toMatchObject({ unsent: false });
  });

  it("whatever fails before the send says so, and an error after it does not", async () => {
    const s = await setup();
    const p = await purchase(s);
    const { balance } = s.deps.chain;
    s.deps.chain.balance = async () => Promise.reject(new Error("429 Too Many Requests"));
    expect(await failure(p.send())).toBeInstanceOf(DemoHttpError);
    expect(await failure(p.send())).toMatchObject({ status: 500, code: "error" });
    expect(s.sent).toHaveLength(0);
    s.deps.chain.balance = balance;
    await p.send();
    const after = await setup();
    const last = await purchase(after);
    const e = await failure(after.sponsor.submit(last.tx, last.built.meta, last.built.mac, () => Promise.reject(new Error("later work failed"))));
    expect(after.sent).toHaveLength(1);
    expect(e).not.toBeInstanceOf(DemoHttpError);
  });

  it("the outcome is the chain's: landed with its signature, or failed with its error", async () => {
    const s = await setup();
    const p = await purchase(s);
    await p.send();
    expect(await p.ask()).toEqual({ outcome: "landed", signature: bs58.encode(s.sent[0].signatures[0]) });
    const read = s.deps.chain.getSignatureStatuses;
    s.deps.chain.getSignatureStatuses = async (sigs) => {
      const { context, value } = await read(sigs);
      return { context, value: value.map((st) => st && { ...st, err: { InstructionError: [2, { Custom: 1 }] } }) };
    };
    expect(await p.ask()).toEqual({ outcome: "failed", signature: bs58.encode(s.sent[0].signatures[0]), error: '{"InstructionError":[2,{"Custom":1}]}' });
  });

  it("a missing transaction is over only when a node that is past its last valid block has not got it, whatever the clock says", async () => {
    const s = await setup();
    const p = await purchase(s);
    let [height, seenUpTo] = [LAST_VALID, 5_000];
    s.deps.chain.getEpochInfo = async () => epochAt(height, 5_000);
    s.deps.chain.getSignatureStatuses = async () => ({ context: { slot: seenUpTo }, value: [null] });
    s.deps.now = () => 1_000_000 + 24 * 3_600_000;
    expect(await p.ask(), "its last valid block may still hold it").toEqual({ outcome: "unknown" });
    height = LAST_VALID + 1;
    seenUpTo = 4_999;
    expect(await p.ask(), "the node that lacks it is behind that block").toEqual({ outcome: "unknown" });
    seenUpTo = 5_000;
    expect(await p.ask()).toEqual({ outcome: "expired" });
    expect(s.sent).toHaveLength(0);
  });

  it("answers only for a transaction we built", async () => {
    const s = await setup();
    const p = await purchase(s);
    await refusedWith(s.sponsor.outcome(p.tx, p.built.meta.replace(/"exp":\d+/, '"exp":0'), p.built.mac), "not-ours");
    await refusedWith(s.sponsor.outcome("x", p.built.meta, p.built.mac), "bad-request");
  });
});

describe("profile saves", () => {
  const DAY = 24 * 3600 * 1000;
  const save = async (s: Rig, name = "Ana") => toIx(await setProfileIx(s.p, name, { kind: "default" }, { payer: s.r, sponsored: true }));
  const send = async (s: Rig, ixs: Ix[]) => {
    const built = await build(s, ixs);
    return s.sponsor.submit(signed(built, s.player), built.meta, built.mac);
  };
  /** A Match the Player opened and nobody joined, one they play, and the ways out of them. */
  async function waysOut(s: Rig) {
    const me = accountPda(s.p);
    const [open, joined] = [matchPda(me, 1n), matchPda(me, 2n)];
    s.put(open, await matchData({ opener: me, game: s.game, a: { player: me, signer: key() } }));
    s.put(joined, await matchData({ opener: me, n: 2n, game: s.game, a: { player: me, signer: key() }, b: { player: accountPda(key()), signer: key() } }));
    return { cancel: [closeIx("refund_match", s.r, open)], finalize: [gameStepIx(s.game, "finalize", joined, s.r)], refund: [gameStepIx(s.game, "refund_untabled", joined, s.r)], close: [closeIx("close_match", s.r, joined)], cashOut: cashOutIx(s.r, s.p, { withAccount: false }) };
  }

  it("have a number of profile saves a day, counted when they are sent", async () => {
    const s = await setup({ limits: { profileSavesPerDay: 2 } });
    for (let i = 0; i < 4; i++) await build(s, [await save(s, `Ana ${i}`)]);
    await send(s, [await save(s, "Ana")]);
    await send(s, [await save(s, "Ana B")]);
    const e = await build(s, [await save(s, "Ana C")]).catch((x) => x);
    expect([e.status, e.code]).toEqual([429, "account-limit"]);
  });
  it("share their lamports with nothing else: a Player's own move in a Game is not paid for", async () => {
    const s = await setup();
    const move: Ix = { programId: s.game, keys: [{ pubkey: s.p, isSigner: true, isWritable: true }], data: new Uint8Array([1]) };
    await refusedWith(build(s, [move]), "unknown-instruction");
    expect(await s.deps.store.used("cont:all", DAY, s.deps.now())).toBe(0);
  });
  it("cost each Account no more than its lamports a day, and all Accounts no more than theirs", async () => {
    const s = await setup();
    const { fee } = JSON.parse((await build(s, [await save(s)])).meta) as { fee: string };
    // the fee the default limits are worked out from
    expect(fee).toBe("10200");
    s.deps.limits.continueCostPerAccount = 2 * Number(fee);
    await send(s, [await save(s, "Ana 1")]);
    await send(s, [await save(s, "Ana 2")]);
    await refusedWith(build(s, [await save(s, "Ana 3")]), "cost-limit");
    expect(await s.deps.store.used("cont:all", DAY, s.deps.now())).toBe(2 * Number(fee));
    s.deps.limits.continueCostPerAccount = DEFAULT_LIMITS.continueCostPerAccount;
    s.deps.limits.continueCostPerDay = 2 * Number(fee);
    await refusedWith(build(s, [await save(s, "Ana 3")]), "global-limit");
  });
  it("two at once for the last of the day's lamports: one is sent", async () => {
    const s = await setup();
    const { fee } = JSON.parse((await build(s, [await save(s)])).meta) as { fee: string };
    s.deps.limits.continueCostPerAccount = Number(fee);
    const built = await Promise.all([build(s, [await save(s, "Ana 1")]), build(s, [await save(s, "Ana 2")])]);
    const results = await Promise.allSettled(built.map((b) => s.sponsor.submit(signed(b, s.player), b.meta, b.mac)));
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(s.sent).toHaveLength(1);
  });
  it("never touch the SOL kept for finishing Matches, at the build or at the send", async () => {
    const s = await setup();
    const seat = Keypair.generate();
    const entry = await build(s, [openMatchIx(s.r, s.p, s.game, { n: 5n, seat: seat.publicKey })]);
    await s.sponsor.submit(signed(entry, s.player, seat), entry.meta, entry.mac);
    const kept = DEFAULT_LIMITS.floor + DEFAULT_LIMITS.completionReserve;
    const ready = await build(s, [await save(s)]);
    const cost = BigInt(JSON.parse(ready.meta).cost);
    s.setBalance(kept + cost - 1n);
    await refusedWith(build(s, [await save(s)]), "sponsor-empty");
    await refusedWith(s.sponsor.submit(signed(ready, s.player), ready.meta, ready.mac), "sponsor-empty");
    for (const ixs of Object.values(await waysOut(s))) await expect(send(s, ixs)).resolves.toMatchObject({ signature: expect.any(String) });
    s.setBalance(kept + cost);
    await s.sponsor.submit(signed(ready, s.player), ready.meta, ready.mac);
  });
  it("a Player with nothing left of these limits still cancels, finishes, is refunded and cashes out", async () => {
    const s = await setup({ limits: { profileSavesPerDay: 1, continueCostPerAccount: 0, continueCostPerDay: 0, accountPerDay: 0, admissionBuildsPerDay: 0 } });
    await refusedWith(build(s, [await save(s)]), "cost-limit");
    await refusedWith(build(s, [openMatchIx(s.r, s.p, s.game)]), "account-limit");
    for (const ixs of Object.values(await waysOut(s))) await expect(send(s, ixs)).resolves.toMatchObject({ signature: expect.any(String) });
    expect(s.sent).toHaveLength(5);
  });
});

describe("a new Account", () => {
  it("is built for a wallet without an Account, and refused when it has one", async () => {
    const s = await setup({ noAccount: true });
    await expect(build(s, [createAccountIx(s.r, s.p)])).resolves.toMatchObject({ class: "admission" });
    const has = await setup();
    await refusedWith(build(has, [createAccountIx(has.r, has.p)]), "has-account");
  });
  it("needs the Invite when the Invite key co-signs, and only once it is redeemed", async () => {
    const closed = await setup({ noAccount: true, invite: { redeemed: false } });
    await refusedWith(build(closed, [createAccountIx(closed.r, closed.p, { invite: closed.inviteKey.publicKey })]), "invite-required");
    const open = await setup({ noAccount: true, invite: { redeemed: true } });
    await expect(build(open, [createAccountIx(open.r, open.p, { invite: open.inviteKey.publicKey })])).resolves.toMatchObject({ class: "admission" });
  });
  it("may come before a purchase and the Player signs both", async () => {
    const s = await setup({ noAccount: true });
    await expect(build(s, [createAccountIx(s.r, s.p), ...buyIxs(s.r, s.p)])).resolves.toMatchObject({ class: "admission" });
  });
});

describe("buying Gemas", () => {
  it("needs the Account and is built when the Tournament is the latest", async () => {
    const s = await setup();
    const built = await build(s, buyIxs(s.r, s.p));
    expect(built).toMatchObject({ class: "admission" });
    await s.sponsor.submit(signed(built, s.player), built.meta, built.mac);
    expect(s.sent[0].message.staticAccountKeys[0]).toEqual(s.r);
  });
  it("needs no Gemas first, but an Account", async () => {
    const poor = await setup({ gemas: 0n });
    await expect(build(poor, buyIxs(poor.r, poor.p))).resolves.toBeTruthy();
    const none = await setup({ noAccount: true });
    await refusedWith(build(none, buyIxs(none.r, none.p)), "no-account");
  });
  it("opens the Tournaments that ended, and only from the next number the Config says", async () => {
    const s = await setup();
    const built = await build(s, buyIxs(s.r, s.p, { now: T7_END + 5 }));
    expect(JSON.parse(built.meta).fronted).not.toBe("0");
    const stale = await setup({ latest: 8n });
    await refusedWith(build(stale, [openTournament(8n, stale.r), ...buyIxs(stale.r, stale.p).slice(-1)]), "bad-tournament");
  });
  it("must pay the latest Tournament", async () => {
    const s = await setup({ latest: 9n });
    await refusedWith(build(s, buyIxs(s.r, s.p)), "bad-tournament");
  });
  it("must pay from the wallet's own token account and name the Config's Reserve", async () => {
    const s = await setup();
    const [buy] = buyIxs(s.r, s.p);
    const source = buy.keys.findIndex((k) => k.pubkey.equals(ataOf(s.p, config.usdcMint)));
    expect(source).toBeGreaterThan(-1);
    buy.keys[source] = { ...buy.keys[source], pubkey: ataOf(key(), config.usdcMint) };
    await refusedWith(build(s, [buy]), "bad-account");
  });
  it("is refused with no Config on chain", async () => {
    const s = await setup({ noConfig: true });
    await refusedWith(build(s, buyIxs(s.r, s.p)), "not-configured");
  });
});

describe("cashing out", () => {
  it("is an exit signed by the wallet, never paused", async () => {
    const s = await setup({ paused: true });
    const built = await build(s, cashOutIx(s.r, s.p, { withAccount: false }));
    expect(built.class).toBe("exit");
    await s.sponsor.submit(signed(built, s.player), built.meta, built.mac);
    expect(s.sent).toHaveLength(1);
  });
  it("funds a missing USDC token account once per wallet", async () => {
    const s = await setup();
    const built = await build(s, cashOutIx(s.r, s.p));
    expect(BigInt(JSON.parse(built.meta).cost)).toBeGreaterThan(2_000_000n);
    await s.sponsor.submit(signed(built, s.player), built.meta, built.mac);
    await refusedWith(build(s, cashOutIx(s.r, s.p)), "setup-already-funded");
  });
  it("to a USDC account that exists: what the page asks for is built, paused or not, without the step that creates it", async () => {
    // The step that creates the account is not signed when the account is there.
    for (const paused of [false, true]) {
      const s = await setup({ paused });
      s.accounts.set(ataOf(s.p, config.usdcMint).toBase58(), { owner: TOKEN_PROGRAM_ID, data: new Uint8Array(165) });
      for (let i = 0; i < 2; i++) {
        const built = await build(s, cashOutIx(s.r, s.p));
        expect(BigInt(JSON.parse(built.meta).cost)).toBeLessThan(100_000n);
        await s.sponsor.submit(signed(built, s.player), built.meta, built.mac);
      }
      const programs = s.sent.flatMap((t) => t.message.staticAccountKeys.map(String));
      expect(s.sent).toHaveLength(2);
      expect(programs).not.toContain(ASSOCIATED_TOKEN_PROGRAM_ID.toBase58());
    }
  });
  it("the rent of a missing USDC account counts once per wallet", async () => {
    const s = await setup();
    s.accounts.set(ataOf(s.p, config.usdcMint).toBase58(), { owner: SystemProgram.programId, data: new Uint8Array(0) });
    const built = await build(s, cashOutIx(s.r, s.p));
    expect(BigInt(JSON.parse(built.meta).cost)).toBeGreaterThan(2_000_000n);
    await s.sponsor.submit(signed(built, s.player), built.meta, built.mac);
    await refusedWith(build(s, cashOutIx(s.r, s.p)), "setup-already-funded");
  });
  it("gives the grant back after a definitive failure", async () => {
    const s = await setup({ sendFails: true });
    const built = await build(s, cashOutIx(s.r, s.p));
    await refusedWith(s.sponsor.submit(signed(built, s.player), built.meta, built.mac), "chain");
    await expect(build(s, cashOutIx(s.r, s.p))).resolves.toBeTruthy();
  });
  it("must use the wallet's own token accounts", async () => {
    const s = await setup();
    const ixs = cashOutIx(s.r, s.p, { withAccount: false });
    const dest = ixs[0].keys.findIndex((k) => k.pubkey.equals(ataOf(s.p, config.usdcMint)));
    ixs[0].keys[dest] = { ...ixs[0].keys[dest], pubkey: ataOf(key(), config.usdcMint) };
    await refusedWith(build(s, ixs), "bad-account");
  });
});

describe("closing", () => {
  async function twoPlayers(s: Rig, over: { private?: boolean; tournament?: bigint } = {}) {
    const opener = accountPda(s.p);
    const other = accountPda(key());
    const match = matchPda(opener, 1n);
    s.put(match, await matchData({ opener, game: s.game, private: over.private, tournament: over.tournament ?? 7n, a: { player: opener, signer: key() }, b: { player: other, signer: key() } }));
    return { opener, other, match };
  }
  it("a refund_match for a Match the Player is in, with the two Accounts and their Protections as remaining accounts", async () => {
    const s = await setup();
    const { opener, other, match } = await twoPlayers(s, { private: true });
    const ix = closeIx("refund_match", s.r, match);
    for (const a of [opener, other, protectionsPda(opener), protectionsPda(other)]) ix.keys.push({ pubkey: a, isSigner: false, isWritable: true });
    await expect(build(s, [ix])).resolves.toMatchObject({ class: "exit" });
  });
  it("a remaining account that is not part of this Match's close is refused", async () => {
    const s = await setup();
    const { match } = await twoPlayers(s, { private: true });
    const ix = closeIx("refund_match", s.r, match);
    ix.keys.push({ pubkey: accountPda(key()), isSigner: false, isWritable: true });
    await refusedWith(build(s, [ix]), "bad-account");
  });
  it("a closing account with the wrong writable flag is refused", async () => {
    const s = await setup();
    const { opener, match } = await twoPlayers(s, { private: true });
    const ix = closeIx("refund_match", s.r, match);
    ix.keys.push({ pubkey: opener, isSigner: false, isWritable: false });
    await refusedWith(build(s, [ix]), "bad-account");
  });
  it("a public Match's close may carry its Tournament, TXP records and shards", async () => {
    const s = await setup();
    const { opener, other, match } = await twoPlayers(s);
    const ix = closeIx("refund_match", s.r, match);
    ix.keys.push({ pubkey: tournamentPda(7n), isSigner: false, isWritable: false });
    for (const a of [opener, other]) {
      ix.keys.push({ pubkey: txpRecordPda(7n, a), isSigner: false, isWritable: true });
      ix.keys.push({ pubkey: shardPda(7n, shardOf(a)), isSigner: false, isWritable: true });
    }
    await expect(build(s, [ix])).resolves.toMatchObject({ class: "exit" });
    const private_ = await setup();
    const p2 = await twoPlayers(private_, { private: true });
    const bad = closeIx("refund_match", private_.r, p2.match);
    bad.keys.push({ pubkey: tournamentPda(7n), isSigner: false, isWritable: false });
    await refusedWith(build(private_, [bad]), "bad-account");
  });
  it("a Match the Player is not in is refused", async () => {
    const s = await setup();
    const match = matchPda(accountPda(key()), 1n);
    s.put(match, await matchData({ opener: accountPda(key()), game: s.game }));
    await refusedWith(build(s, [closeIx("close_match", s.r, match)]), "not-your-match");
  });
  it("a Game step that fronts a receipt frees the holds of closed Matches before it is refused on a tight float", async () => {
    const s = await setup();
    const seat = Keypair.generate();
    const open = await build(s, [openMatchIx(s.r, s.p, s.game, { n: 5n, seat: seat.publicKey })]);
    await s.sponsor.submit(signed(open, s.player, seat), open.meta, open.mac);
    const reserve = DEFAULT_LIMITS.completionReserve;
    expect(await s.deps.store.held()).toBe(reserve);
    const { opener, other, match } = await twoPlayers(s);
    const extras = [opener, other, protectionsPda(opener), protectionsPda(other)].map((pubkey) => ({ pubkey, isWritable: true }));
    const fin = gameStepIx(s.game, "finalize", match, s.r, extras);
    // The float covers the finalize (its fee and receipt) only without Match 5's reserve.
    const { cost } = JSON.parse((await build(s, [fin])).meta) as { cost: string };
    s.setBalance(BigInt(cost) + reserve / 2n);
    await refusedWith(build(s, [fin]), "sponsor-empty");
    s.put(accountPda(s.p), await accountData(50n * GEMA, s.p, 6n));
    await refusedWith(build(s, [fin]), "sponsor-empty");
    const retryAt = s.deps.now() + 10_000;
    s.deps.now = () => retryAt;
    await expect(build(s, [fin])).resolves.toMatchObject({ class: "exit" });
    expect(await s.deps.store.held()).toBe(0n);
  });
  it("a Match that is not there has nothing to close", async () => {
    const s = await setup();
    await expect(build(s, [closeIx("close_match", s.r, matchPda(accountPda(s.p), 9n))])).rejects.toBeTruthy();
  });
  it("a Game's finalize carries the same closing accounts, after up to three open_tournament", async () => {
    const s = await setup();
    const { opener, other, match } = await twoPlayers(s);
    const extras = [opener, other, protectionsPda(opener), protectionsPda(other)].map((pubkey) => ({ pubkey, isWritable: true }));
    const fin = gameStepIx(s.game, "finalize", match, s.r, extras);
    await expect(build(s, [fin])).resolves.toMatchObject({ class: "exit" });
    const stranger = gameStepIx(s.game, "finalize", match, s.r, [{ pubkey: accountPda(key()), isWritable: true }]);
    await refusedWith(build(s, [stranger]), "bad-account");
    const withOpen = [openTournament(8n, s.r), gameStepIx(s.game, "finalize", match, s.r, [...extras, { pubkey: txpRecordPda(8n, opener), isWritable: true }, { pubkey: shardPda(8n, shardOf(opener)), isWritable: true }, { pubkey: tournamentPda(8n), isWritable: false }])];
    await expect(build(s, withOpen)).resolves.toMatchObject({ class: "exit" });
  });
});

describe("how the request was vouched for", () => {
  it("a token-only request may enter but never buy, cash out, create an Account or close", async () => {
    const s = await setup();
    await expect(build(s, [openMatchIx(s.r, s.p, s.game)], "user-1", { kind: "token" })).resolves.toMatchObject({ class: "admission" });
    await refusedWith(build(s, buyIxs(s.r, s.p), "user-1", { kind: "token" }), "wallet-only");
    await refusedWith(build(s, cashOutIx(s.r, s.p), "user-1", { kind: "token" }), "wallet-only");
    const fresh = await setup({ noAccount: true });
    await refusedWith(build(fresh, [createAccountIx(fresh.r, fresh.p)], "user-1", { kind: "token" }), "wallet-only");
  });
  it("a seat request may send a close for its Match with the key the Match names, and nothing else", async () => {
    const s = await setup();
    const seat = Keypair.generate();
    const opener = accountPda(s.p);
    const match = matchPda(opener, 1n);
    s.put(match, await matchData({ opener, game: s.game, a: { player: opener, signer: seat.publicKey }, b: { player: accountPda(key()), signer: key() } }));
    const auth = { kind: "seat" as const, signer: seat.publicKey, match };
    await expect(build(s, [gameStepIx(s.game, "finalize", match, s.r)], null, auth)).resolves.toMatchObject({ class: "exit" });
    await refusedWith(build(s, [gameStepIx(s.game, "finalize", match, s.r)], null, { ...auth, signer: key() }), "not-your-seat-key");
    await refusedWith(build(s, [openMatchIx(s.r, s.p, s.game)], null, auth), "wallet-only");
    await refusedWith(build(s, cashOutIx(s.r, s.p), null, auth), "wallet-only");
    await refusedWith(build(s, [gameStepIx(s.game, "finalize", match, s.r)], null, { ...auth, match: matchPda(opener, 2n) }), "bad-request");
  });
});

describe("confirmed join backstop", () => {
  async function joined(freeAfter = 0) {
    const s = await setup({ paused: true, limits: { buildsPerDay: 1 } });
    const opener = key();
    const match = matchPda(opener, 1n);
    const game = GAME_IDS.holdem;
    s.put(match, await matchData({ opener, game, b: { player: accountPda(s.p), signer: key() } }));
    const joinedAt = T7_END - CORE_WINDOW_SECS;
    let elapsed = 0;
    s.deps.now = () => (joinedAt + elapsed) * 1000;
    s.deps.presence = openerStays(s.deps);
    const pool = new MemoryTablePool(s.deps.now);
    pool.publish("holdem", [0, 1].map((index) => ({ generation: 1, index, epoch: 3n })));
    s.deps.assigner = new Assigner({
      operator: Keypair.generate(), leases: new MemoryLeaseStore(), now: s.deps.now,
      tables: async (g) => elapsed >= freeAfter ? pool.tables(g) : [],
      claim: (g, pick, id) => pool.claim(g, pick, id),
    });
    const tx = rawTx("outside-sponsor", [coreIx("join_match", { player_authority: s.p.toBase58(), match_state: match.toBase58() })], { blockTime: joinedAt });
    const run = () => s.sponsor.backstopJoins([tx, tx], async (ms) => { elapsed += ms / 1000; });
    return { ...s, match, game, pool, run, elapsed: () => elapsed };
  }

  it("assigns the join without a page when a table first frees after 20s, before refund", async () => {
    const s = await joined(30);
    await s.run();
    expect(s.sent).toHaveLength(1);
    expect(s.elapsed()).toBeGreaterThanOrEqual(30);
    expect(s.elapsed()).toBeLessThan(TABLE_WAIT_SECS);
    const message = s.sent[0].message;
    const ix = message.compiledInstructions.at(-1)!;
    expect(message.staticAccountKeys[ix.programIdIndex]).toEqual(s.game);
    expect(message.staticAccountKeys[ix.accountKeyIndexes[2]]).toEqual(s.match);
    expect(await s.pool.tables("holdem")).toHaveLength(1);
  });

  it("leaves the page's outstanding build alone and stops once its Assignment exists", async () => {
    const s = await joined();
    const built = await s.sponsor.buildTable(s.p, s.match);
    const [address] = PublicKey.findProgramAddressSync([Buffer.from("assign"), s.match.toBuffer()], s.game);
    const read = s.deps.chain.account;
    s.deps.chain.account = async (key) => {
      if (key.equals(address) && s.elapsed() > 0) return { owner: s.game, data: Buffer.alloc(100) };
      return read(key);
    };
    await s.run();
    expect(s.sent).toHaveLength(0);
    expect(s.elapsed()).toBeGreaterThan(0);
    expect(s.elapsed()).toBeLessThan(TABLE_WAIT_SECS);
    await s.sponsor.submit(signed(built), built.meta, built.mac);
    expect(s.sent).toHaveLength(1);
  });

  it("records the table of a join that landed with one, however often the database fails first: its page may be closed", async () => {
    const s = await joined();
    const [address] = PublicKey.findProgramAddressSync([Buffer.from("assign"), s.match.toBuffer()], s.game);
    const data = Buffer.alloc(100);
    data.writeUInt16LE(1, 41);
    data.writeUInt16LE(1, 43);
    data.writeBigUInt64LE(3n, 45);
    s.accounts.set(address.toBase58(), { owner: s.game, data });
    const claim = s.pool.claim.bind(s.pool);
    let failures = 4;
    s.pool.claim = async (...a) => (failures-- > 0 ? Promise.reject(new TypeError("fetch failed")) : claim(...a));
    await s.run();
    expect(s.sent).toHaveLength(0);
    expect((await s.pool.tables("holdem")).map((t) => t.index)).toEqual([0]);
  });

  it("stops at the refund window even if a table becomes free then", async () => {
    const s = await joined(TABLE_WAIT_SECS);
    await s.run();
    expect(s.sent).toHaveLength(0);
    expect(s.elapsed()).toBeLessThanOrEqual(TABLE_WAIT_SECS);
  });
});

describe("round trips of a sponsored join (runtime-perf 02)", () => {
  /** Wraps every method of `target` so each call is counted under its name in `into`. */
  function counting<T extends object>(target: T, into: Map<string, number>, order: string[] = []): T {
    return new Proxy(target, {
      get(t, p, r) {
        const v = Reflect.get(t, p, r);
        if (typeof v !== "function" || typeof p !== "string") return v;
        return (...a: unknown[]) => {
          into.set(p, (into.get(p) ?? 0) + 1);
          order.push(p);
          return (v as (...a: unknown[]) => unknown).apply(t, a);
        };
      },
    });
  }

  async function joinRig() {
    const s = await setup({ game: GAME_IDS.holdem });
    const opener = accountPda(key());
    s.put(matchPda(opener, 2n), await matchData({ opener, n: 2n, game: s.game }));
    const pool = new MemoryTablePool(s.deps.now);
    pool.publish("holdem", [{ generation: 1, index: 0, epoch: 3n }]);
    const chain = new Map<string, number>();
    const db = new Map<string, number>();
    const order: string[] = [];
    s.deps.chain = counting(s.deps.chain, chain, order);
    s.deps.store = counting(s.deps.store, db, order);
    s.deps.presence = counting(openerStays(s.deps), db);
    const listed = s.deps.isListed;
    s.deps.isListed = async (p) => (chain.set("isListed", (chain.get("isListed") ?? 0) + 1), listed(p));
    s.deps.assigner = new Assigner({
      operator: Keypair.generate(), leases: counting(new MemoryLeaseStore(), db), now: s.deps.now,
      tables: async (g) => (db.set("tables", (db.get("tables") ?? 0) + 1), pool.tables(g)),
      claim: (g, pick, id) => pool.claim(g, pick, id),
    });
    const seat = Keypair.generate();
    const join = joinMatchIx(s.r, s.p, s.game, { opener, n: 2n, seat: seat.publicKey });
    return { ...s, chain, db, order, seat, join, opener };
  }
  it("reads a join's accounts in one batch, and asks for the blockhash once its limits are taken", async () => {
    const s = await joinRig();
    await build(s, [s.join]);
    expect(s.chain.get("accounts")).toBe(1);
    expect(s.chain.get("account")).toBeUndefined();
    expect(s.order.indexOf("latestBlockhash")).toBeGreaterThan(s.order.indexOf("admit"));
  });
  it("reads each account on its own when the batch read fails", async () => {
    const s = await joinRig();
    s.deps.chain.accounts = async () => {
      throw new Error("429");
    };
    await expect(build(s, [s.join])).resolves.toMatchObject({ class: "admission" });
    // the five it meant to batch: the Account, the Match, its opener's Protections and the Game's two listing records
    expect(s.chain.get("account")).toBe(5);
  });
  it("answers a sent join before its completion check and the low-balance check, which run after the response", async () => {
    const s = await joinRig();
    const built = await build(s, [s.join]);
    // Under the low-balance mark (1 SOL), still room for the entry above the floor.
    s.setBalance(900_000_000n);
    let alerted = 0;
    s.deps.alertLowBalance = async () => void alerted++;
    s.chain.clear();
    const later: (() => Promise<void>)[] = [];
    const { signature } = await s.sponsor.submit(signed(built, s.player, s.seat), built.meta, built.mac, (work) => void later.push(work));
    expect(signature).toBe("sig1");
    expect(later).toHaveLength(1);
    expect(s.chain.get("getTransaction")).toBeUndefined();
    expect(alerted).toBe(0);
    await later[0]();
    expect(s.chain.get("getTransaction")).toBe(1);
    expect(alerted).toBe(1);
    expect((await s.deps.store.pendingCompletions()).length).toBe(0);
  });
  it("a Match already joined gets its table without the 18+ confirmation: only entering asks for it", async () => {
    const s = await joinRig();
    s.deps.ageConfirmed = async () => false;
    s.put(matchPda(s.opener, 2n), await matchData({ opener: s.opener, n: 2n, game: s.game, b: { player: accountPda(s.p), signer: key() } }));
    s.deps.now = () => (T7_END - CORE_WINDOW_SECS) * 1000;
    s.deps.presence = openerStays(s.deps);
    await expect(s.sponsor.buildTable(s.p, matchPda(s.opener, 2n))).resolves.toMatchObject({ class: "exit" });
  });
  describe("a join the Player pays for", () => {
    it("is refused without the 18+ confirmation, or when it cannot be read, and holds no table", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const s = await selfPaid();
      s.deps.ageConfirmed = async () => false;
      await refusedWith(s.assign(), "age-required");
      s.deps.ageConfirmed = async () => Promise.reject(new Error("timeout"));
      await refusedWith(s.assign(), "age-unread");
      s.deps.ageConfirmed = async () => true;
      await expect(s.assign()).resolves.toMatchObject({ meta: expect.any(String) });
      log.mockRestore();
    });
    const selfPaid = async (gemas = 50n * GEMA) => {
      const s = await joinRig();
      s.put(accountPda(s.p), await accountData(gemas, s.p));
      const own = joinMatchIx(s.p, s.p, s.game, { opener: s.opener, n: 2n, seat: s.seat.publicKey });
      return { ...s, own, assign: (ix = own) => s.sponsor.buildSelfPaid(s.p, wire([ix])) };
    };

    it("takes a table only for an Account that holds the entry's Gemas", async () => {
      const low = await selfPaid(ENTRY - 1n);
      await refusedWith(low.assign(), "no-gemas");
      expect(low.db.get("tables")).toBeUndefined();
      await expect((await selfPaid(ENTRY)).assign()).resolves.toMatchObject({ expiresAt: expect.any(Number) });
    });
    it("is checked like a sponsored one: a Challenge for another Player and an opener on a Break take no table", async () => {
      const s = await selfPaid();
      s.put(matchPda(s.opener, 2n), await matchData({ opener: s.opener, n: 2n, game: s.game, private: true, opponent: accountPda(key()) }));
      await refusedWith(s.assign(), "not-invited");
      s.put(matchPda(s.opener, 2n), await matchData({ opener: s.opener, n: 2n, game: s.game }));
      const away = Buffer.alloc(AWAY_BYTES);
      away.writeBigInt64LE(2_000n, AWAY_BYTES - 16);
      s.put(protectionsPda(s.opener), away);
      await refusedWith(s.assign(), "opener-away");
      expect(s.db.get("tables")).toBeUndefined();
    });
  });

  describe("tables held by joins that are never sent", () => {
    const SUB = "did:privy:ana";
    const HOUR = 3600 * 1000;
    const DAY = 24 * HOUR;
    /** One Account, 64 free tables, and the four ways a page asks for a join: sponsored or self-paid, vouched for by the wallet or the login. */
    async function rig(limits: Partial<Limits> = {}) {
      const s = await joinRig();
      Object.assign(s.deps.limits, limits);
      let now = s.deps.now();
      s.deps.now = () => now;
      s.deps.presence = openerStays(s.deps);
      const pool = new MemoryTablePool(s.deps.now);
      pool.publish("holdem", Array.from({ length: 64 }, (_, index) => ({ generation: 1, index, epoch: 3n })));
      const until = new Map<string, number>();
      let leases = 0;
      const store = new MemoryLeaseStore();
      s.deps.assigner = new Assigner({
        operator: Keypair.generate(), now: s.deps.now, tables: (g) => pool.tables(g), claim: (g, pick, id) => pool.claim(g, pick, id),
        leases: {
          take: async (k, h, ttl, at) => {
            const ok = await store.take(k, h, ttl, at);
            if (ok && k.startsWith("holdem/")) {
              leases++;
              until.set(k, at + ttl);
            }
            return ok;
          },
          extend: (...a) => store.extend(...a),
          last: (key) => store.last(key),
          release: async (k, h) => (until.delete(k), store.release(k, h)),
        },
      });
      const own = joinMatchIx(s.p, s.p, s.game, { opener: s.opener, n: 2n, seat: s.seat.publicKey });
      const ways = {
        "sponsored, by the wallet": () => build(s, [s.join], SUB),
        "sponsored, by the login": () => build(s, [s.join], SUB, { kind: "token" }),
        "self-paid, by the wallet": () => s.sponsor.buildSelfPaid(s.p, wire([own])),
        "self-paid, by the login": () => s.sponsor.buildSelfPaid(s.p, wire([own]), { kind: "token" }),
      };
      const land = (index: number) => {
        const match = matchPda(s.opener, 2n);
        const data = Buffer.alloc(300);
        match.toBuffer().copy(data, 9);
        data.writeUInt16LE(1, 41);
        data.writeUInt16LE(index, 43);
        data.writeBigUInt64LE(3n, 45);
        s.accounts.set(PublicKey.findProgramAddressSync([Buffer.from("assign"), match.toBuffer()], s.game)[0].toBase58(), { owner: s.game, data });
      };
      return { ...s, ways, land, pass: (ms: number) => (now += ms), leases: () => leases, held: () => [...until.values()].filter((t) => t > now).length, unsent: () => s.deps.store.used(`unsent:${s.p.toBase58()}`, DAY, now) };
    }

    it("an Account holds one table at a time, whichever way it asks", async () => {
      const s = await rig();
      for (const ask of Object.values(s.ways)) await ask().catch(() => null);
      expect(s.held()).toBe(1);
    });
    it("all four ways spend the Account's one count of builds", async () => {
      const s = await rig({ admissionBuildsPerDay: 3 });
      const [a, b, c, d] = Object.values(s.ways);
      for (const ask of [a, b, c]) await ask().catch(() => null);
      for (const ask of [a, b, c, d]) await refusedWith(ask(), "account-limit");
    });
    it("an Account that asks all day and sends nothing takes the day's few tables, and no more", async () => {
      const s = await rig();
      let most = 0;
      // By every way there is, as soon as a lease ends (91 s) until long after the day's few are gone, then on through the day.
      for (let t = 0, gap; t < DAY - 91_000; t += gap) {
        gap = t < HOUR ? 91_000 : HOUR / 2;
        for (const ask of Object.values(s.ways)) await ask().catch(() => null);
        most = Math.max(most, s.held());
        s.pass(Math.min(gap, DAY - 91_000 - t));
      }
      expect([most, s.leases()]).toEqual([1, DEFAULT_LIMITS.unsentTablesPerDay]);
    });
    it("past the day's few the Player still joins: the join goes without its table and the page asks for it afterwards", async () => {
      const s = await rig({ unsentTablesPerDay: 0 });
      const built = await s.ways["sponsored, by the login"]();
      expect(built).toMatchObject({ class: "admission", table: true });
      await expect(s.sponsor.submit(signed(built, s.player, s.seat), built.meta, built.mac)).resolves.toMatchObject({ signature: "sig1" });
      // the page then sends a self-paid join alone, as when no table is free
      await refusedWith(s.ways["self-paid, by the wallet"](), "no-table");
      s.deps.now = () => (T7_END - CORE_WINDOW_SECS) * 1000;
      s.put(matchPda(s.opener, 2n), await matchData({ opener: s.opener, n: 2n, game: s.game, b: { player: accountPda(s.p), signer: key() } }));
      await expect(s.sponsor.buildTable(s.p, matchPda(s.opener, 2n))).resolves.toMatchObject({ class: "exit" });
    });
    it("a sent join gives its place back once, however often it is sent", async () => {
      const s = await rig();
      await s.ways["sponsored, by the wallet"]();
      s.pass(91_000);
      const built = await s.ways["sponsored, by the wallet"]();
      expect(await s.unsent()).toBe(2);
      const tx = signed(built, s.player, s.seat);
      for (let i = 0; i < 3; i++) await s.sponsor.submit(tx, built.meta, built.mac);
      expect(await s.unsent()).toBe(1);
    });
    it("a self-paid join gives its place back once its Assignment is on chain, once however often the page says so", async () => {
      const s = await rig();
      await s.ways["self-paid, by the wallet"]();
      s.pass(START_WINDOW_MS + 1_000);
      const { meta, mac } = await s.ways["self-paid, by the wallet"]();
      expect(await s.sponsor.confirmSelfPaid(meta, mac)).toBe(false);
      expect(await s.unsent()).toBe(2);
      s.land(0);
      for (let i = 0; i < 3; i++) expect(await s.sponsor.confirmSelfPaid(meta, mac)).toBe(true);
      expect(await s.unsent()).toBe(1);
    });
    it("a join refused at the send frees its table and its place at once, so the Player's own copy gets one", async () => {
      const cases: Record<string, (s: Awaited<ReturnType<typeof rig>>) => void> = {
        "account-limit": (s) => void (s.deps.limits.accountPerDay = 0),
        "sponsor-paused": (s) => s.setBalance(DEFAULT_LIMITS.floor),
        "sponsor-empty": (s) => s.setBalance(0n),
        chain: (s) => void (s.deps.chain.send = async () => Promise.reject(new ChainTransactionFailed("custom program error 0x1"))),
      };
      for (const [code, refuse] of Object.entries(cases)) {
        const s = await rig();
        const built = await s.ways["sponsored, by the wallet"]();
        expect(s.held(), code).toBe(1);
        refuse(s);
        await refusedWith(s.sponsor.submit(signed(built, s.player, s.seat), built.meta, built.mac), code);
        expect([s.held(), await s.unsent()], code).toEqual([0, 0]);
        await expect(s.ways["self-paid, by the wallet"](), code).resolves.toMatchObject({ tx: expect.any(String) });
      }
      const s = await rig();
      const built = await s.ways["sponsored, by the wallet"]();
      s.deps.store.prepareCompletion = async () => Promise.reject(new Error("database gone"));
      await refusedWith(s.sponsor.submit(signed(built, s.player, s.seat), built.meta, built.mac), "error");
      expect(s.held()).toBe(0);
    });
    it("a refused copy leaves the table to the join that is already on its way", async () => {
      const s = await rig();
      const built = await s.ways["sponsored, by the wallet"]();
      const send = () => s.sponsor.submit(signed(built, s.player, s.seat), built.meta, built.mac);
      let answer!: () => void;
      s.deps.chain.send = () => new Promise((resolve) => (answer = () => resolve("sig")));
      const first = send();
      await vi.waitFor(() => expect(answer).toBeDefined());
      // Another copy meets each refusal while the first is still out.
      s.deps.chain.send = async () => Promise.reject(new ChainTransactionFailed("custom program error 0x1"));
      await refusedWith(send(), "chain");
      s.deps.closed = () => true;
      await refusedWith(send(), "entries-closed");
      s.deps.closed = undefined;
      s.setBalance(0n);
      await refusedWith(send(), "sponsor-empty");
      expect(s.held()).toBe(1);
      answer();
      await first;
      expect(s.held()).toBe(1);
    });
    it("a join whose fate is unknown, one never signed, and one sent too late keep the lease they have", async () => {
      const s = await rig();
      const built = await s.ways["sponsored, by the wallet"]();
      await refusedWith(s.sponsor.submit(signed(built, s.seat), built.meta, built.mac), "unsigned");
      expect([s.held(), await s.unsent()]).toEqual([1, 1]);
      s.deps.chain.send = async () => Promise.reject(new Error("not confirmed in time"));
      await refusedWith(s.sponsor.submit(signed(built, s.player, s.seat), built.meta, built.mac), "chain");
      expect(s.held()).toBe(1);
      s.pass(BUILD_TTL_MS + 1);
      await refusedWith(s.sponsor.submit(signed(built, s.player, s.seat), built.meta, built.mac), "expired");
      expect(s.held()).toBe(1);
    });
    it("a build that ends without a table, or fails after taking one, uses up no place", async () => {
      const s = await rig();
      s.deps.lookupTables = async () => Promise.reject(new Error("rpc down"));
      for (const ask of Object.values(s.ways)) await expect(ask()).rejects.toThrow("rpc down");
      s.deps.lookupTables = async () => [];
      s.deps.presence = { rows: async () => [] };
      await expect(s.ways["sponsored, by the wallet"]()).resolves.toMatchObject({ table: true });
      expect([await s.unsent(), s.held()]).toEqual([0, 0]);
    });
  });

  describe("the table of a sponsored join whose confirmation the server did not see", () => {
    async function sentJoin() {
      const s = await joinRig();
      let now = s.deps.now();
      s.deps.now = () => now;
      const claimed: string[] = [];
      const db = { down: false };
      const leases = new MemoryLeaseStore();
      s.deps.assigner = new Assigner({
        operator: Keypair.generate(), leases, now: s.deps.now,
        tables: async () => [{ generation: 1, index: 0, epoch: 3n }],
        claim: async (g, pick, match) => {
          if (db.down) throw new TypeError("fetch failed");
          return claimed.push(`${g}/${pick.generation}/${pick.index}/${pick.epoch} ${match}`), true;
        },
      });
      const built = await build(s, [s.join]);
      const tx = signed(built, s.player, s.seat);
      const table = `holdem/1/0/3 ${s.opener.toBase58()}-2`;
      return { ...s, claimed, db, leases, table, wait: (ms: number) => (now += ms), send: (schedule?: Schedule) => s.sponsor.submit(tx, built.meta, built.mac, schedule), ask: () => s.sponsor.outcome(tx, built.meta, built.mac) };
    }
    /** It reaches the chain, and the server gives up waiting for it. */
    const gaveUp = async (s: Awaited<ReturnType<typeof sentJoin>>) => {
      const { send } = s.deps.chain;
      s.deps.chain.send = async (...a) => (await send(...a), Promise.reject(new Error("not confirmed in time")));
      await refusedWith(s.send(), "chain");
      expect(s.claimed).toEqual([]);
    };

    it("is held for the Match's whole start window before the join goes out", async () => {
      const s = await sentJoin();
      const { send } = s.deps.chain;
      let heldFor = 0;
      s.deps.chain.send = async (...a) => {
        const left = (await s.leases.last("holdem/1/0/3"))!.until - s.deps.now();
        heldFor = left;
        return send(...a);
      };
      await s.send();
      expect(heldFor).toBe(START_WINDOW_MS);
    });
    it("cannot be held: the join is not sent, and the page hears that", async () => {
      const s = await sentJoin();
      s.leases.extend = async () => Promise.reject(new TypeError("fetch failed"));
      expect(await s.send().catch((e: unknown) => e)).toMatchObject({ status: 500, code: "error" });
      expect(s.sent).toHaveLength(0);
    });
    it("is claimed when the page asks what became of the join and it landed", async () => {
      const s = await sentJoin();
      await gaveUp(s);
      expect(await s.ask()).toMatchObject({ outcome: "landed" });
      expect(s.claimed).toEqual([s.table]);
    });
    it("is not claimed for a join asked about long after: its Match may be over and the table back in the pool", async () => {
      const s = await sentJoin();
      await gaveUp(s);
      s.wait(10 * 60_000);
      expect(await s.ask()).toMatchObject({ outcome: "landed" });
      expect(s.claimed).toEqual([]);
    });
    it("the answer does not depend on the claim", async () => {
      const s = await sentJoin();
      await gaveUp(s);
      s.db.down = true;
      expect(await s.ask()).toMatchObject({ outcome: "landed" });
    });
    it("is claimed after the answer when the claim failed before it", async () => {
      const s = await sentJoin();
      s.db.down = true;
      let later!: () => Promise<void>;
      await s.send(async (work) => void (later = work));
      expect(s.claimed).toEqual([]);
      s.db.down = false;
      await later();
      expect(s.claimed).toEqual([s.table]);
    });
  });

  describe("confirming a join the Player paid for", () => {
    /** The Assignment the Game keeps for the Match, naming one table (the head every Game's Assignment shares). */
    const assignmentData = (match: PublicKey, t: { generation: number; index: number; epoch: bigint }) => {
      const data = Buffer.alloc(300);
      match.toBuffer().copy(data, 9);
      data.writeUInt16LE(t.generation, 41);
      data.writeUInt16LE(t.index, 43);
      data.writeBigUInt64LE(t.epoch, 45);
      return data;
    };
    async function built() {
      const s = await joinRig();
      let now = s.deps.now();
      s.deps.now = () => now;
      const claimed: string[] = [];
      s.deps.assigner = new Assigner({
        operator: Keypair.generate(), leases: new MemoryLeaseStore(), now: s.deps.now,
        tables: async () => [{ generation: 1, index: 0, epoch: 3n }],
        claim: async (g, pick, match) => (claimed.push(`${g}/${pick.generation}/${pick.index}/${pick.epoch} ${match}`), true),
      });
      const match = matchPda(s.opener, 2n);
      const { meta, mac } = await s.sponsor.buildSelfPaid(s.p, wire([joinMatchIx(s.p, s.p, s.game, { opener: s.opener, n: 2n, seat: s.seat.publicKey })]));
      const [address] = PublicKey.findProgramAddressSync([Buffer.from("assign"), match.toBuffer()], s.game);
      const land = (t: { generation: number; index: number; epoch: bigint }) => s.accounts.set(address.toBase58(), { owner: s.game, data: assignmentData(match, t) });
      return { ...s, claimed, land, meta, wait: (ms: number) => (now += ms), confirm: () => s.sponsor.confirmSelfPaid(meta, mac) };
    }

    it("claims the table once the Match's Assignment names it", async () => {
      const s = await built();
      expect(await s.confirm()).toBe(false);
      s.land({ generation: 1, index: 0, epoch: 3n });
      expect(await s.confirm()).toBe(true);
      expect(s.claimed).toEqual([`holdem/1/0/3 ${s.opener.toBase58()}-2`]);
    });
    it("claims nothing when the Assignment names another table, generation or epoch", async () => {
      for (const other of [{ generation: 1, index: 1, epoch: 3n }, { generation: 2, index: 0, epoch: 3n }, { generation: 1, index: 0, epoch: 4n }]) {
        const s = await built();
        s.land(other);
        expect(await s.confirm()).toBe(false);
        expect(s.claimed).toEqual([]);
      }
    });
    it("claims nothing from an account too short to be an Assignment", async () => {
      const s = await built();
      s.accounts.set(PublicKey.findProgramAddressSync([Buffer.from("assign"), matchPda(s.opener, 2n).toBuffer()], s.game)[0].toBase58(), { owner: s.game, data: Buffer.alloc(20) });
      expect(await s.confirm()).toBe(false);
    });
    it("claims the table of a join built before builds had an expiry, on the same proof", async () => {
      const s = await built();
      const { match, game, assign } = JSON.parse(s.meta);
      const old = JSON.stringify({ match, game, assign });
      const confirm = () => s.sponsor.confirmSelfPaid(old, createHmac("sha256", s.deps.macKey).update("self-paid-confirm").update("|").update(old).digest("base64"));
      expect(await confirm()).toBe(false);
      s.land({ generation: 1, index: 0, epoch: 4n });
      expect(await confirm()).toBe(false);
      s.land({ generation: 1, index: 0, epoch: 3n });
      expect(await confirm()).toBe(true);
      expect(s.claimed).toHaveLength(1);
    });
    it("is good for a slow wallet and the page's retries, then expires", async () => {
      const s = await built();
      s.land({ generation: 1, index: 0, epoch: 3n });
      s.wait(120_000);
      expect(await s.confirm()).toBe(true);
      s.wait(SELF_CONFIRM_TTL_MS);
      expect(await s.confirm()).toBe(false);
      expect(s.claimed).toHaveLength(1);
    });
  });

  describe("a join the Player pays for, on a Game whose record is behind its program", () => {
    async function selfPaid() {
      const s = await joinRig();
      return { ...s, own: joinMatchIx(s.p, s.p, s.game, { opener: s.opener, n: 2n, seat: s.seat.publicKey }) };
    }

    it("the refresh is sent alone first, then the join is built with its table: one join, one assign_match", async () => {
      const s = await selfPaid();
      let behind = true;
      const recorded: string[] = [];
      s.deps.build = { behind: async () => behind, record: async (p) => (recorded.push(p.toBase58()), void (behind = false)) };
      const built = await s.sponsor.buildSelfPaid(s.p, wire([s.own]));
      expect(recorded).toEqual([s.game.toBase58()]);
      const message = VersionedTransaction.deserialize(Buffer.from(built.tx, "base64")).message;
      const programs = message.compiledInstructions.map((i) => message.staticAccountKeys[i.programIdIndex].toBase58());
      expect(programs.filter((p) => p === CORE_ID.toBase58())).toHaveLength(1);
      expect(programs.at(-1)).toBe(s.game.toBase58());
      expect(message.staticAccountKeys[0].equals(s.p)).toBe(true);
    });

    it("while the refresh cannot go through nothing is built and no table is taken", async () => {
      const s = await selfPaid();
      s.deps.build = { behind: async () => true, record: async () => { throw new Error("ProgramTooLarge"); } };
      const e = await s.sponsor.buildSelfPaid(s.p, wire([s.own])).catch((x) => x);
      expect([e.status, e.code]).toEqual([503, "game-updating"]);
      expect(s.db.get("tables")).toBeUndefined();
    });
  });

  const snapshot = (m: Map<string, number>) => Object.fromEntries([...m].sort(([a], [b]) => a.localeCompare(b)));

  it("a join's build and submit read the chain and the counters this many times", async () => {
    const s = await joinRig();
    const built = await build(s, [s.join]);
    expect(built.table).toBeUndefined();
    expect({ chain: snapshot(s.chain), db: snapshot(s.db) }).toMatchInlineSnapshot(`
      {
        "chain": {
          "accounts": 1,
          "balance": 1,
          "isListed": 1,
          "latestBlockhash": 1,
        },
        "db": {
          "admit": 1,
          "held": 1,
          "last": 1,
          "rows": 1,
          "tables": 1,
          "take": 4,
        },
      }
    `);
    s.chain.clear();
    s.db.clear();
    const later: (() => Promise<void>)[] = [];
    await s.sponsor.submit(signed(built, s.player, s.seat), built.meta, built.mac, (work) => void later.push(work));
    expect({ chain: snapshot(s.chain), db: snapshot(s.db) }).toMatchInlineSnapshot(`
      {
        "chain": {
          "balance": 1,
          "send": 1,
        },
        "db": {
          "admit": 1,
          "extend": 1,
          "held": 1,
          "last": 1,
          "prepareCompletion": 1,
          "release": 1,
        },
      }
    `);
  });
});
