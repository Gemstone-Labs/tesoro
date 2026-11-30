import assert from "node:assert/strict";
import { describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { finishDeps } from "./safety-sweep-chain.ts";
import { finishMatch } from "../../app/src/lib/chain/finish-match.ts";
import { Budget, type Ctx } from "./act.ts";
import { accountBytes, bookBytes, ixNameOf, potBytes, storeBytes, ticketBytes, zeroOf } from "./fixtures.ts";
import { OVERFLOW_MATCH, POT_AT, basketOf, bookOf, ckptOf, countersOf, decodeStore, matchOverflowId, overflowAddress, spillOf } from "./kit.ts";
import { protectionsPda } from "../../app/src/lib/chain/native.ts";
import { loadIdl } from "./runtime.ts";
import { CHUNK_CU_TARGET, closeRemaining, driveMatch, fullAccounts, planChunk, planSizedChunk, realDeps, viewOf, type Deps, type MatchView } from "./settle.ts";
import type { Info, Reader } from "./supply.ts";

const core = new anchor.Program(loadIdl("tesoro_core"), new anchor.AnchorProvider(new Connection("http://127.0.0.1:1"), new anchor.Wallet(Keypair.generate()), {}));
const k = () => Keypair.generate().publicKey;
const info = (data: Buffer): Info => ({ data, executable: false, lamports: 1, owner: PublicKey.default });
const reader = (accounts: Map<string, Buffer>): Reader => ({ async many(keys) { return keys.map((x) => (accounts.has(x.toBase58()) ? info(accounts.get(x.toBase58())!) : null)); } });

const alice = k();
const bob = k();
const potA = k();
const potB = k();
const matchAddr = k();
const payer = k();

async function matchView(over: { stage?: object; sources?: PublicKey[]; cut?: bigint[]; room?: { account: PublicKey; left: number }[]; phases?: object[]; kind?: object; funderA?: PublicKey } = {}): Promise<MatchView> {
  const idl = core.idl as any;
  const run = zeroOf(idl, { defined: { name: "run" } });
  if (over.kind) run.kind = over.kind;
  run.phases = [...(over.phases ?? [{ back: [0] }]), ...Array(4).fill({ back: [0] })].slice(0, 4);
  run.nPhases = (over.phases ?? [{ back: [0] }]).length;
  run.cutLeft = [[new anchor.BN(0), new anchor.BN(0), new anchor.BN(0)], (over.cut ?? [0n, 0n, 0n]).map((v) => new anchor.BN(v.toString()))];
  const bytes = await accountBytes(core, "MatchState", {
    inner: { id: { opener: alice.toBytes(), n: new anchor.BN(7) }, a: { player: alice.toBytes(), funder: (over.funderA ?? alice).toBytes() }, b: { player: bob.toBytes(), funder: bob.toBytes(), shareBps: 0 }, stage: over.stage ?? { settling: {} }, run },
    payer,
    pots: [potA, potB],
  });
  const account: any = core.coder.accounts.decode("matchState", bytes);
  account.room = over.room ?? [];
  return viewOf(matchAddr, account);
}

function world(sources: PublicKey[], opts: { fullSpillOf?: PublicKey } = {}) {
  const accounts = new Map<string, Buffer>();
  for (const a of [alice, bob]) {
    accounts.set(basketOf(a).toBase58(), storeBytes([{ amount: 1n }], { account: a, capacity: 4 }));
    const full = opts.fullSpillOf?.equals(a);
    accounts.set(spillOf(a).toBase58(), storeBytes(full ? [{ amount: 1n }] : [], { account: a, capacity: full ? 1 : 3 }));
  }
  if (opts.fullSpillOf) accounts.set(basketOf(opts.fullSpillOf).toBase58(), storeBytes([{ amount: 1n }], { account: opts.fullSpillOf, capacity: 1 }));
  accounts.set(potA.toBase58(), ticketBytes({ account: alice, state: 2, payer: alice }, sources.map((s) => ({ source: s, amount: 5n, side: 1 }))));
  accounts.set(potB.toBase58(), ticketBytes({ account: bob, state: 2, payer: bob }, sources.map((s) => ({ source: s, amount: 5n }))));
  for (const s of sources) {
    accounts.set(bookOf(s).toBase58(), bookBytes([0, 0, 0, 0]));
  }
  return accounts;
}

const ctxOf = (dryRun = false): Ctx => ({ core, conn: { getBalance: async () => 1e9 }, payer: Keypair.generate(), settings: { dryRun }, budget: new Budget(1e15), lz: new Budget(1e15) }) as unknown as Ctx;

describe("planning a chunk", () => {
  it("brings the credited Accounts' stores and the books of the Sources the steps touch", async () => {
    const sources = [k(), k()];
    const view = await matchView();
    const l = { view, pots: [] as any, stores: [decodeStore(world(sources).get(potA.toBase58())!, POT_AT), decodeStore(world(sources).get(potB.toBase58())!, POT_AT)] };
    const plan = await planChunk(core, reader(world(sources)), payer, l, 4);
    const keys = new Set(plan!.ix.keys.map((x) => x.pubkey.toBase58()));
    for (const a of [alice, bob]) assert.ok(keys.has(basketOf(a).toBase58()) && keys.has(spillOf(a).toBase58()));
    // the run starts at Back(0): both lines of pot A
    for (const s of sources) assert.ok(keys.has(bookOf(s).toBase58()));
    assert.equal(ixNameOf(core, plan!.ix), "matchChunk");
    assert.equal(plan!.steps, 4);
  });

  it("brings the overflow record of an Account that has one for this Match, and only that one", async () => {
    const sources = [k()];
    const view = await matchView();
    const accounts = world(sources);
    const record = overflowAddress(alice, OVERFLOW_MATCH, matchOverflowId(view.ref));
    accounts.set(record.toBase58(), Buffer.alloc(300));
    const l = { view, pots: [] as any, stores: [decodeStore(accounts.get(potA.toBase58())!, POT_AT), decodeStore(accounts.get(potB.toBase58())!, POT_AT)] };
    const plan = await planChunk(core, reader(accounts), payer, l, 4);
    const keys = plan!.ix.keys.map((x) => x.pubkey.toBase58());
    assert.ok(keys.includes(record.toBase58()));
    assert.ok(!keys.includes(overflowAddress(bob, OVERFLOW_MATCH, matchOverflowId(view.ref)).toBase58()), "Bob has none");
  });
  it("asks for fewer steps when the accounts do not fit one transaction", async () => {
    const sources = Array.from({ length: 12 }, k);
    const view = await matchView();
    const accounts = world(sources);
    for (const s of sources) {
      accounts.set(bookOf(s).toBase58(), bookBytes([0, 40, 0, 40]));
      for (const cls of [1, 3]) for (const page of [0, 1, 2]) accounts.set(ckptOf(s, cls, page).toBase58(), Buffer.alloc(8));
    }
    const l = { view, pots: [] as any, stores: [decodeStore(accounts.get(potA.toBase58())!, POT_AT), decodeStore(accounts.get(potB.toBase58())!, POT_AT)] };
    const plan = await planChunk(core, reader(accounts), payer, l, 12);
    assert.ok(plan!.steps < 12 && plan!.steps >= 1, `steps ${plan!.steps}`);
  });

  it("takes fewer steps until the simulated chunk fits the compute target", async () => {
    const sources = Array.from({ length: 8 }, k);
    const view = await matchView();
    const accounts = world(sources);
    const l = { view, pots: [] as any, stores: [decodeStore(accounts.get(potA.toBase58())!, POT_AT), decodeStore(accounts.get(potB.toBase58())!, POT_AT)] };
    const tried: number[] = [];
    // 50,000 CU of loading plus 20,000 per step: the target allows (125,000 - 50,000) / 20,000 = 3 steps
    const simulate = async (ixs: any[]) => {
      const steps = ixs[0].data[8];
      tried.push(steps);
      return 50_000 + 20_000 * steps;
    };
    const d = { read: reader(accounts), simulate } as unknown as Deps;
    const plan = await planSizedChunk({ core, payer: Keypair.generate() }, d, l, {}, "match=test");
    assert.ok(plan!.steps >= 1 && 50_000 + 20_000 * plan!.steps <= CHUNK_CU_TARGET, `steps ${plan!.steps} after ${tried}`);
    assert.equal(plan!.steps, 3);
    assert.ok(tried[0] > plan!.steps, `started above the final size: ${tried}`);
  });

  it("sends the chunk as planned when its compute cannot be measured, and keeps one step when even that is over", async () => {
    const sources = Array.from({ length: 8 }, k);
    const view = await matchView();
    const accounts = world(sources);
    const l = { view, pots: [] as any, stores: [decodeStore(accounts.get(potA.toBase58())!, POT_AT), decodeStore(accounts.get(potB.toBase58())!, POT_AT)] };
    const blind = await planSizedChunk({ core, payer: Keypair.generate() }, { read: reader(accounts), simulate: async () => null } as unknown as Deps, l, {}, "match=test");
    assert.equal(blind!.steps, 6);
    const heavy = await planSizedChunk({ core, payer: Keypair.generate() }, { read: reader(accounts), simulate: async () => 900_000 } as unknown as Deps, l, {}, "match=test");
    assert.equal(heavy!.steps, 1);
  });

  it("reports a Source whose book is missing", async () => {
    const s = k();
    const view = await matchView();
    const accounts = world([s]);
    accounts.delete(bookOf(s).toBase58());
    const l = { view, pots: [] as any, stores: [decodeStore(accounts.get(potA.toBase58())!, POT_AT), decodeStore(accounts.get(potB.toBase58())!, POT_AT)] };
    assert.deepEqual((await planChunk(core, reader(accounts), payer, l, 4))!.missing.map((m) => m.toBase58()), [s.toBase58()]);
  });

  it("finds the Accounts whose basket and spill are full", async () => {
    const full = await fullAccounts(reader(world([], { fullSpillOf: bob })), [alice, bob]);
    assert.deepEqual(full.map((a) => a.toBase58()), [bob.toBase58()]);
  });
});

describe("closing", () => {
  it("passes the spill of every Account that still holds room, and both Players' counters", async () => {
    const studio = k();
    const view = await matchView({ stage: { closed: {} }, room: [{ account: studio, left: 2 }, { account: alice, left: 1 }] });
    const keys = closeRemaining(view).map((m) => m.pubkey.toBase58());
    assert.deepEqual(keys, [spillOf(studio), spillOf(alice), countersOf(alice), countersOf(bob)].map((x) => x.toBase58()));
  });

  it("passes both funders' Protections when the Match was refunded, so their Entry Limit counts come back", async () => {
    const protectionsOf = (a: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("protections"), a.toBuffer()], core.programId)[0];
    const refunded = await matchView({ stage: { closed: {} }, kind: { cancelled: {} } });
    assert.deepEqual(
      closeRemaining(refunded).map((m) => m.pubkey.toBase58()),
      [countersOf(alice), countersOf(bob), protectionsOf(alice), protectionsOf(bob)].map((x) => x.toBase58()),
    );
    assert.ok(closeRemaining(refunded).every((m) => m.isWritable));
    // a Draw was played: nothing is given back
    const drawn = await matchView({ stage: { closed: {} }, kind: { draw: {} } });
    assert.equal(closeRemaining(drawn).length, 2);
  });

  // An unplayed entry goes back to the Entry Limit it counted on, so each funder's Protections come along. A played Match
  // (Win, Draw, No-show) counts its entries and passes none.
  it("passes each funder's Protections, writable, when the entries came back unplayed", async () => {
    const backer = k();
    for (const kind of [{ cancelled: {} }, { abandoned: {} }, { gameUpgraded: {} }, { byGame: {} }]) {
      const view = await matchView({ stage: { closed: {} }, kind, funderA: backer });
      const metas = closeRemaining(view);
      assert.deepEqual(metas.map((m) => m.pubkey.toBase58()), [countersOf(alice), countersOf(bob), protectionsPda(backer), protectionsPda(bob)].map((x) => x.toBase58()), Object.keys(kind)[0]);
      assert.ok(metas.every((m) => m.isWritable && !m.isSigner));
    }
    for (const kind of [{ draw: {} }, { noShow: {} }]) {
      const view = await matchView({ stage: { closed: {} }, kind, funderA: backer });
      assert.equal(closeRemaining(view).length, 2, Object.keys(kind)[0]);
    }
  });
});

describe("driving a Match", () => {
  function deps(script: { next: MatchView[]; reports: ({ done: boolean; blocked: boolean } | null)[]; accounts: Map<string, Buffer> }) {
    const sent: string[] = [];
    const d: Deps = {
      read: reader(script.accounts),
      send: async (ixs) => {
        sent.push(ixs.map((i) => ixNameOf(core, i)).join("+"));
        return `sig${sent.length}`;
      },
      refetch: async () => script.next.shift() ?? null,
      report: async (_sig, ref) => {
        const r = script.reports.shift();
        return r ? { type: "chunk", opener: ref.opener.toBase58(), n: ref.n, chunkNo: 1, steps: 1, ...r } : null;
      },
      tables: async () => [],
    };
    return { d, sent };
  }

  it("runs chunks until the run is done, then closes the Match", async () => {
    const s = k();
    const accounts = world([s]);
    const settling = await matchView();
    const closed = await matchView({ stage: { closed: {} } });
    const { d, sent } = deps({ next: [settling, closed], reports: [{ done: false, blocked: false }, { done: true, blocked: false }], accounts });
    const n = await driveMatch(ctxOf(), settling, d);
    assert.deepEqual(sent, ["matchChunk", "matchChunk", "closeMatch"]);
    assert.equal(n, 3);
  });

  it("creates missing checkpoint pages before a fee cut seals the paid Studio tranche", async () => {
    const source = k();
    const accounts = world([source]);
    const settling = await matchView({ phases: [{ cuts: [1] }], cut: [1n, 1n, 1n] });
    const closed = await matchView({ stage: { closed: {} } });
    const { d, sent } = deps({ next: [closed], reports: [{ done: true, blocked: false }], accounts });
    const send = d.send;
    d.send = async (ixs, opts) => {
      for (const ix of ixs) {
        if (ixNameOf(core, ix) === "initCkptPage") accounts.set(ix.keys[2].pubkey.toBase58(), Buffer.alloc(10));
        if (ixNameOf(core, ix) === "matchChunk") {
          const studioPage = ckptOf(source, 1, 0).toBase58();
          assert.ok(accounts.has(studioPage), "Create the Studio checkpoint page before settling a fee cut");
          assert.ok(ix.keys.some((k) => k.pubkey.toBase58() === studioPage));
        }
      }
      return send(ixs, opts);
    };
    await driveMatch(ctxOf(), settling, d);
    assert.deepEqual(sent, ["initCkptPage", "initCkptPage", "matchChunk", "closeMatch"]);
  });

  it("grows the spill of the Account that has no room when the chunk reports blocked, then goes on", async () => {
    const accounts = world([k()], { fullSpillOf: bob });
    const settling = await matchView();
    const closed = await matchView({ stage: { closed: {} } });
    const { d, sent } = deps({ next: [settling, closed], reports: [{ done: false, blocked: true }, { done: true, blocked: false }], accounts });
    await driveMatch(ctxOf(), settling, d);
    assert.deepEqual(sent, ["matchChunk", "growStore", "matchChunk", "closeMatch"]);
  });

  it("sends nothing in dry-run mode", async () => {
    const accounts = world([k()]);
    const { d, sent } = deps({ next: [], reports: [], accounts });
    assert.equal(await driveMatch(ctxOf(true), await matchView(), d), 0);
    assert.deepEqual(sent, []);
  });

  it("leaves an Open or Active Match to its Game", async () => {
    const accounts = world([]);
    const { d, sent } = deps({ next: [], reports: [], accounts });
    assert.equal(await driveMatch(ctxOf(), await matchView({ stage: { active: {} } }), d), 0);
    assert.deepEqual(sent, []);
  });
});

describe("sizing a chunk by simulation", () => {
  it("a simulation that failed is unknown, never a fit, whatever units it reports", async () => {
    const payer = Keypair.generate();
    let result: { err: unknown; unitsConsumed?: number } = { err: { InstructionError: [1, { Custom: 6000 }] }, unitsConsumed: 4_200 };
    const conn = { getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 0 }), simulateTransaction: async () => ({ context: { slot: 0 }, value: result }) } as unknown as Connection;
    const deps = realDeps({ conn, payer } as unknown as Ctx);
    const ix = new anchor.web3.TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(8) });
    assert.equal(await deps.simulate!([ix], { units: 300_000 }), null);
    result = { err: null, unitsConsumed: 98_000 };
    assert.equal(await deps.simulate!([ix], { units: 300_000 }), 98_000);
  });
});

// ---- a chunk that runs out of compute (match-compute ticket 03) -----------------------------------------------------

/**
 * A Settling Match whose Pot A has seven lines to send back, one per Source, behind a fake RPC: it dry-runs and lands
 * `match_chunk` from its own cursor, credits each line it passes, and answers a dry run of more than `room` steps as the
 * runtime does when the chunk runs out of compute. A chunk that would run out is refused if sent.
 */
async function sevenLines() {
  const sources = Array.from({ length: 7 }, k);
  const accounts = world(sources);
  const start = await matchView();
  // `cuts`: steps that take part of a fee cut first. Each counts in the run's `steps` and leaves its phase and line where they were.
  const state = { room: 2, line: 0, cuts: 0, steps: 0, credited: [] as string[], simulated: [] as number[], sent: [] as number[] };
  const run = () => ({ ...start.inner.run, lineI: state.line, steps: state.steps });
  const account = () => (state.line < sources.length ? { inner: { ...start.inner, run: run() }, payer, pots: [potA, potB], room: [] } : null);
  const chunkOf = (tx: VersionedTransaction) => {
    const keys = tx.message.getAccountKeys().staticAccountKeys;
    for (const ix of tx.message.compiledInstructions) {
      const named = { data: Buffer.from(ix.data), accounts: ix.accountKeyIndexes.map((i) => keys[i].toBase58()) };
      if (ixNameOf(core, named) === "matchChunk") return { steps: named.data[8], accounts: named.accounts };
    }
    throw new Error("not a match_chunk");
  };
  const refusal = { err: { InstructionError: [1, "ProgramFailedToComplete"] }, logs: [`Program ${PublicKey.default.toBase58()} failed: exceeded CUs meter at BPF instruction`], unitsConsumed: 399_850 };
  const conn = {
    getMultipleAccountsInfo: (keys: PublicKey[]) => reader(accounts).many(keys),
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 10 }),
    simulateTransaction: async (tx: VersionedTransaction) => {
      const { steps } = chunkOf(tx);
      state.simulated.push(steps);
      return { context: { slot: 0 }, value: steps > state.room ? refusal : { err: null, unitsConsumed: 40_000 + 10_000 * steps } };
    },
    sendRawTransaction: async (raw: Uint8Array) => {
      const { steps, accounts: passed } = chunkOf(VersionedTransaction.deserialize(raw));
      assert.ok(steps <= state.room, `a chunk of ${steps} steps was sent and runs out of compute`);
      const cut = Math.min(state.cuts, steps);
      state.cuts -= cut;
      const moved = Math.min(sources.length - state.line, steps - cut);
      state.steps += cut + moved;
      for (const source of sources.slice(state.line, state.line + moved)) {
        assert.ok(passed.includes(bookOf(source).toBase58()), "the chunk must resume at the Match's cursor");
        state.credited.push(source.toBase58());
      }
      state.line += moved;
      state.sent.push(steps);
      return `sig${state.sent.length}`;
    },
    getSignatureStatuses: async () => ({ context: { slot: 0 }, value: [{ err: null, confirmationStatus: "confirmed" }] }),
    getBalance: async () => 1e9,
  } as unknown as Connection;
  const fetch = async () => (account() ? viewOf(matchAddr, account()) : null);
  const ctx = { ...ctxOf(), conn, payer: Keypair.generate(), core: { methods: core.methods, coder: core.coder, programId: core.programId, account: { matchState: { fetchNullable: async () => account() } } } } as unknown as Ctx;
  return { state, expected: sources.map((s) => s.toBase58()), accounts, ctx, fetch };
}

describe("a chunk that runs out of compute", () => {
  /** The keeper's two finishers of a head-to-head Match, each run once over what is left of it. */
  const finishers: Record<string, (m: Awaited<ReturnType<typeof sevenLines>>) => Promise<unknown>> = {
    "the settle job (driveMatch)": async (m) => {
      const deps: Deps = { ...realDeps(m.ctx), read: reader(m.accounts), refetch: m.fetch, report: async () => null, tables: async () => [] };
      return driveMatch(m.ctx, (await m.fetch())!, deps);
    },
    "the safety sweep (finishDeps)": (m) => finishMatch(finishDeps(m.ctx, () => "match"), matchAddr),
  };

  it("the safety sweep goes on after a one-step chunk that took only part of a fee cut", async () => {
    const m = await sevenLines();
    m.state.room = 1;
    m.state.cuts = 2;
    const result = await finishMatch(finishDeps(m.ctx, () => "match"), matchAddr);
    assert.deepEqual([result.done, result.stalled], [true, undefined]);
    assert.deepEqual(m.state.credited, m.expected);
  });

  for (const [name, finish] of Object.entries(finishers)) {
    it(`${name} sends only smaller chunks that fit, and pays each line once`, async () => {
      const m = await sevenLines();
      await finish(m);
      assert.ok(m.state.simulated[0] > 2, "the first proposal is a multi-step chunk that runs out");
      assert.ok(m.state.sent.every((s) => s <= 2));
      assert.deepEqual(m.state.credited, m.expected);
    });

    it(`${name} fails when one step runs out, keeps what landed, and a later run pays the rest once`, async () => {
      const m = await sevenLines();
      const send = m.ctx.conn.sendRawTransaction.bind(m.ctx.conn);
      let first = true;
      m.ctx.conn.sendRawTransaction = async (raw, opts) => {
        const sig = await send(raw, opts);
        if (first) m.state.room = 0;
        first = false;
        return sig;
      };
      await assert.rejects(finish(m), /compute exhausted/);
      assert.equal(m.state.sent.length, 1);
      const landed = m.state.line;
      assert.ok(landed > 0 && landed < 7);
      assert.equal(m.state.simulated.at(-1), 1, "one step was tried before giving up");
      assert.deepEqual(m.state.credited, m.expected.slice(0, landed));
      m.state.room = 2;
      await finish(m);
      assert.deepEqual(m.state.credited, m.expected);
    });
  }
});
