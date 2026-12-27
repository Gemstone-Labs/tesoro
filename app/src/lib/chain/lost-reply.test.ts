import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TxFailedError, TxUnconfirmedError } from "@/games/block-puzzle/tx";
import { UNCONFIRMED, plainError } from "../errors";
import type { ChainMatch } from "./read";

/**
 * Entries when the network loses a reply. A Match entry takes the Player's Gemas, so one press may enter one Match, whatever the
 * page was told and however often the Player reloads and presses again. The real entry flow and sponsor client run against a
 * small chain: an Account whose `next_match` counts its Matches, as tesoro_core does. Only the network is replaced.
 */
const w = vi.hoisted(() => ({
  matches: new Map<string, { entry: number; game: string; seat: 0 | 1; status: string; challenge?: boolean; invited?: string }>(),
  next: 0n,
  opens: [] as { n: bigint; entry: number }[],
  readable: true,
  /** Runs once, just after a Match was read. */
  afterRead: null as null | (() => void),
  /** Open Matches of other Players the Queue lists. */
  listed: [] as string[],
  joins: [] as string[],
  sendBase: null as unknown as (...a: unknown[]) => Promise<string>,
}));
const me = Keypair.generate();
const ACCOUNT = "9vMJfxuKxXBoEa7rM12mYLMwTacLMLDJqHozw96WQL8i";
const keyOf = (n: bigint) => `${ACCOUNT}-${n}`;

vi.mock("./client", () => ({
  getChain: () => ({ base: { getAccountInfo: async () => ({ data: Buffer.alloc(0) }), getBalance: async () => 1e9 }, sendBase: (...a: unknown[]) => w.sendBase(...a), sendSignedRaw: (...a: unknown[]) => w.sendBase(...a) }),
}));
vi.mock("./core/pdas", async (orig) => ({ ...(await orig<typeof import("./core/pdas")>()), accountPda: () => new PublicKey(ACCOUNT) }));
vi.mock("./core/state", async (orig) => ({ ...(await orig<typeof import("./core/state")>()), decodeAccount: () => ({ nextMatch: w.next }), decodeMatch: () => ({ game: PublicKey.default }) }));
vi.mock("./core/ix", async (orig) => ({ ...(await orig<typeof import("./core/ix")>()), openMatchIx: (o: { n: bigint; entry: bigint }) => (w.opens.push({ n: o.n, entry: Number(o.entry / 1_000_000n) }), { programId: PublicKey.default, keys: [], data: Buffer.alloc(0) }), joinMatchIx: (o: { opener: PublicKey; n: bigint }) => (w.joins.push(`${o.opener.toBase58()}-${o.n}`), { programId: PublicKey.default, keys: [], data: Buffer.alloc(0) }) }));
vi.mock("./presence", async (orig) => ({ ...(await orig<typeof import("./presence")>()), freshLeases: async () => null, filterByLease: (ids: string[]) => ids }));
vi.mock("./game-listing", () => ({ assertGameListed: async () => undefined }));
vi.mock("./demo-client", () => ({ ensureSol: async () => undefined }));
vi.mock("./age-client", async (orig) => ({ ...(await orig<typeof import("./age-client")>()), requireStoredAge: async () => undefined }));
vi.mock("@/lib/seat/seat-key", async (orig) => ({ ...(await orig<typeof import("@/lib/seat/seat-key")>()), seatKeys: () => ({ forMatch: async () => ({ publicKey: PublicKey.default, signMessage: async () => new Uint8Array(64) }), find: async () => null }) }));
vi.mock("@/lib/seat/cosigned", () => ({ cosigned: (s: unknown) => s }));
vi.mock("./read", async (orig) => ({
  ...(await orig<typeof import("./read")>()),
  fetchAccountState: async () => ({ exists: true, accountKey: new PublicKey(ACCOUNT) }),
  fetchMatch: async (id: string): Promise<Partial<ChainMatch> | null> => {
    if (!w.readable) throw new TypeError("Failed to fetch");
    const m = w.matches.get(id);
    const after = w.afterRead;
    w.afterRead = null;
    after?.();
    return m ? ({ id, challenge: m.challenge ?? true, seat: m.seat, entry: m.entry, game: m.game, status: m.status, invited: m.invited ?? null, running: null, opponent: null, backerSeat: null, sides: [null, null], asset: 0, deadline: 9e9 } as never) : null;
  },
  // The list reads lag: a Match that landed a moment ago is not in them.
  listLiveMatchIds: async () => [],
  listQueueMatchIds: async () => w.listed,
  queueSeats: async () => ({}),
}));

const relayer = Keypair.generate().publicKey;
const built = { message: Buffer.from(new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: [] }).compileToV0Message().serialize()).toString("base64"), meta: "{}", mac: "mac" };
/** As the server builds it for a Player: their wallet must sign too. */
const builtForMe = { ...built, message: Buffer.from(new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: [{ programId: PublicKey.default, keys: [{ pubkey: me.publicKey, isSigner: true, isWritable: false }], data: Buffer.alloc(0) }] }).compileToV0Message().serialize()).toString("base64") };
const wallet = () => ({ publicKey: me.publicKey, signSerialized: async (b: Uint8Array) => b, signTransaction: async (t: unknown) => t, signMessage: async () => new Uint8Array(64) }) as never;
const noToken = async () => null;

/** The transaction the page last built lands: the Match exists and the Account's counter moves on. A second one for the same `n` cannot. */
function land() {
  const { n, entry } = w.opens.at(-1)!;
  if (n !== w.next) throw new Error("the program opens only the Account's next Match");
  w.matches.set(keyOf(n), { entry, game: "block-puzzle", seat: 0, status: "open" });
  w.next = n + 1n;
}

type Reply = () => unknown;
const lost: Reply = () => {
  throw new TypeError("Failed to fetch");
};
/** The app's routes. `submit` and `outcome` answer as told; a throw is a lost reply. */
function routes(submit: Reply, outcome: Reply = lost, paused = false) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    const answers: Record<string, Reply> = {
      "/api/sponsor": () => ({ relayer: relayer.toBase58(), paused, low: false }),
      "/api/sponsor/entries": () => ({ closed: false }),
      "/api/sponsor/build": () => built,
      "/api/sponsor/submit": submit,
      "/api/sponsor/outcome": outcome,
    };
    return Response.json((await answers[url]?.()) ?? {}, { status: answers[url] ? 200 : 404 });
  });
  return calls;
}
async function ends<T>(p: Promise<T>): Promise<{ value?: T; error?: Error }> {
  const got = p.then((value) => ({ value }), (error: Error) => ({ error }));
  await vi.runAllTimersAsync();
  return got;
}
const flow = () => import("./match-flow");
const challenge = async (entry = 5) => (await flow()).createChallenge(wallet(), entry, noToken);

beforeAll(async () => void (await flow()), 60_000);
beforeEach(async () => {
  vi.useFakeTimers();
  const kept = new Map<string, string>();
  // A reload lets go of the old page's locks.
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  w.matches.clear();
  w.next = 7n;
  w.opens.length = 0;
  w.joins.length = 0;
  w.listed = [];
  w.afterRead = null;
  w.readable = true;
  w.sendBase = async () => "own-sig";
  (await import("./entry")).resetRelayerCacheForTest();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("opening a Challenge", () => {
  it("landed, but the reply was lost: the Player goes on to it, and nothing is called failed", async () => {
    routes(() => (land(), lost()), () => ({ outcome: "landed", signature: "sig" }));
    expect(await ends(challenge())).toEqual({ value: keyOf(7n) });
  });

  it("landed, and the server could not say: the Match on chain does", async () => {
    routes(() => (land(), lost()));
    expect(await ends(challenge())).toEqual({ value: keyOf(7n) });
  });

  it("landed, and nothing could say: the Player is told to check, and pressing again goes to that Challenge and takes no second entry", async () => {
    routes(() => ((w.readable = false), land(), lost()));
    expect((await ends(challenge())).error?.message).toMatch(/has not confirmed it yet/);
    w.readable = true;
    routes(() => (land(), { signature: "second" }));
    expect((await ends(challenge())).value).toBe(keyOf(7n));
    expect(w.matches.size).toBe(1);
  });

  it("the Player reloads while it is on its way and presses again: one Challenge, one entry", async () => {
    routes(() => (land(), new Promise(() => undefined)));
    void challenge().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(w.matches.size).toBe(1);
    routes(() => (land(), { signature: "second" }));
    expect((await ends(challenge())).value).toBe(keyOf(7n));
    expect(w.matches.size).toBe(1);
  });

  it("the wallet paid and the reply was lost: pressing again takes no second entry", async () => {
    routes(lost, lost, true);
    w.sendBase = async () => {
      land();
      w.readable = false;
      throw new TxUnconfirmedError("sig");
    };
    await ends(challenge());
    w.readable = true;
    w.sendBase = async () => (land(), "second");
    expect((await ends(challenge())).value).toBe(keyOf(7n));
    expect(w.matches.size).toBe(1);
  });

  it("never landed: pressing again opens it", async () => {
    routes(lost, () => ({ outcome: "expired" }));
    expect(plainError((await ends(challenge())).error)).toMatch(/nothing was taken/);
    routes(() => (land(), { signature: "second" }));
    expect((await ends(challenge())).value).toBe(keyOf(7n));
    expect([...w.matches.keys()]).toEqual([keyOf(7n)]);
  });

  it("never sent (the server asks for the 18+ confirmation first): pressing again opens it", async () => {
    routes(() => (land(), { signature: "sig" }));
    const answer = fetch;
    vi.stubGlobal("fetch", async (url: string) => (url === "/api/sponsor/build" ? Response.json({ error: "Confirm you are 18 or older.", code: "age-unconfirmed" }, { status: 403 }) : answer(url)));
    expect((await ends(challenge())).error).toBeInstanceOf(Error);
    expect(w.matches.size).toBe(0);
    vi.stubGlobal("fetch", answer);
    expect((await ends(challenge())).value).toBe(keyOf(7n));
    expect([...w.matches.keys()]).toEqual([keyOf(7n)]);
  });

  it("one that is done does not stand in for the next: the same Challenge twice on purpose is two", async () => {
    routes(() => (land(), { signature: "sig" }));
    expect((await ends(challenge())).value).toBe(keyOf(7n));
    expect((await ends(challenge())).value).toBe(keyOf(8n));
  });

  it("an unclear one of $5 does not stand in for one of $1", async () => {
    routes(() => ((w.readable = false), land(), lost()));
    await ends(challenge(5));
    w.readable = true;
    routes(() => (land(), { signature: "sig" }));
    expect((await ends(challenge(1))).value).toBe(keyOf(8n));
  });
});

/** A page that sent an entry and was then reloaded: its request is still on the way, and nobody hears the answer. */
async function reloaded(enter: () => Promise<unknown>) {
  routes(() => new Promise(() => undefined));
  void enter().catch(() => undefined);
  await vi.advanceTimersByTimeAsync(5_000);
}

describe("an entry still on its way when the page is reloaded", () => {
  const THEIRS = `${Keypair.generate().publicKey.toBase58()}-3`;
  const queue = async () => (await flow()).enterQueue(wallet(), 5, noToken, "block-puzzle");
  const quick = async () => (await flow()).enterQuickPlay(wallet(), 5, noToken, ["block-puzzle"]);
  const theirMatch = () => {
    w.matches.set(THEIRS, { entry: 5, game: "block-puzzle", seat: null as never, status: "open", challenge: false });
    w.listed = [THEIRS];
  };
  const took = () => [...w.matches.values()].filter((m) => m.seat !== null).length + w.joins.length;

  it.each([["Play now", queue], ["Quick play", quick]])("%s waits for it, and joins nobody else's Match when it lands", async (_what, enter) => {
    await reloaded(enter);
    expect(w.opens).toHaveLength(1);
    theirMatch();
    let asked = 0;
    routes(() => ({ signature: "second" }), () => (++asked === 3 ? (land(), { outcome: "landed", signature: "sig" }) : { outcome: "unknown" }));
    expect((await ends(enter())).value).toMatchObject({ id: keyOf(7n), via: "existing" });
    expect(took()).toBe(1);
  });

  it("Play now enters the next one once the first can no longer land", async () => {
    await reloaded(queue);
    theirMatch();
    routes(() => ({ signature: "second" }), () => ({ outcome: "expired" }));
    expect((await ends(queue())).value).toMatchObject({ id: THEIRS, via: "joined" });
  });

  it("Play now enters nothing while nobody can say what became of it", async () => {
    await reloaded(queue);
    theirMatch();
    const calls = routes(() => ({ signature: "second" }));
    expect((await ends(queue())).error?.message).toMatch(/still going through/);
    expect(calls).not.toContain("/api/sponsor/submit");
  });

  it("nobody can say even long after: its Match does, and while that cannot be read nothing else is entered", async () => {
    await reloaded(queue);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    land();
    theirMatch();
    w.readable = false;
    const calls = routes(() => ({ signature: "second" }));
    for (let press = 0; press < 2; press++) expect((await ends(queue())).error).toBeDefined();
    w.readable = true;
    expect((await ends(queue())).value).toMatchObject({ id: keyOf(7n), via: "existing" });
    expect(calls).not.toContain("/api/sponsor/submit");
    expect(took()).toBe(1);
  });

  it("the Match it went into cannot be read: nothing else is entered", async () => {
    routes(() => (land(), { signature: "sig" }));
    await ends(queue());
    theirMatch();
    w.readable = false;
    const calls = routes(() => ({ signature: "second" }));
    expect((await ends(queue())).error).toBeDefined();
    expect(calls).not.toContain("/api/sponsor/submit");
  });

  it("a Challenge that lands just after the second press looked for it is still the only one", async () => {
    await reloaded(challenge);
    w.afterRead = land;
    routes(() => (land(), { signature: "second" }), () => (w.matches.size ? { outcome: "landed", signature: "sig" } : { outcome: "unknown" }));
    expect((await ends(challenge())).value).toBe(keyOf(7n));
    expect(w.matches.size).toBe(1);
  });

  it.each([["cannot be written", "setItem"], ["cannot be read", "getItem"]])("the browser's storage %s: nothing is sent", async (_what, method) => {
    theirMatch();
    for (const enter of [queue, quick, challenge, async () => (await import("./entry")).sendEntryTx(wallet(), noToken, async () => [])] as (() => Promise<unknown>)[]) {
      const calls = routes(() => ({ signature: "sig" }));
      vi.stubGlobal("localStorage", { ...localStorage, [method]: () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); } });
      expect(plainError((await ends(enter())).error)).toMatch(/could not save this entry, so it was not sent/);
      expect(calls).not.toContain("/api/sponsor/submit");
    }
  });

  it("accepting a Challenge waits for it too", async () => {
    await reloaded(queue);
    theirMatch();
    const calls = routes(() => ({ signature: "second" }));
    expect((await ends((await flow()).joinChallenge(wallet(), THEIRS, noToken))).error?.message).toMatch(/still going through/);
    expect(calls).not.toContain("/api/sponsor/submit");
  });
});

describe("a Challenge that was never sent", () => {
  const other = Keypair.generate().publicKey.toBase58();
  it.each([
    ["a Match waiting in the Queue", { challenge: false }],
    ["a Challenge for another Player", { invited: other }],
  ])("%s took its number since: pressing again opens the Challenge", async (_what, taken) => {
    routes(lost, () => ({ outcome: "expired" }));
    await ends(challenge());
    w.matches.set(keyOf(7n), { entry: 5, game: "block-puzzle", seat: 0, status: "open", ...taken });
    w.next = 8n;
    routes(() => (land(), { signature: "sig" }));
    expect((await ends(challenge())).value).toBe(keyOf(8n));
  });
});

describe("accepting a Challenge", () => {
  const KEY = `${Keypair.generate().publicKey.toBase58()}-3`;
  const accept = async () => (await flow()).joinChallenge(wallet(), KEY, noToken);
  beforeEach(() => void w.matches.set(KEY, { entry: 5, game: "block-puzzle", seat: null as never, status: "open" }));
  const join = () => void w.matches.set(KEY, { entry: 5, game: "block-puzzle", seat: 1, status: "active" });

  it("landed, but nobody could say so: the seat on chain does, and the Player goes on to the Match", async () => {
    routes(() => (join(), lost()));
    expect(await ends(accept())).toEqual({ value: undefined });
  });
  it("nobody can say and the seat is not there: the Player is told to check, not that it failed", async () => {
    routes(lost);
    expect((await ends(accept())).error?.message).toMatch(/has not confirmed it yet/);
  });
  it("a refusal on chain is still a refusal", async () => {
    routes(lost, lost, true);
    w.sendBase = async () => {
      throw new TxFailedError("sig", { InstructionError: [0, { Custom: 6001 }] });
    };
    expect((await ends(accept())).error).toBeInstanceOf(TxFailedError);
  });
});

describe("any sponsored entry", () => {
  const enter = async () => (await import("./entry")).sendEntryTx(wallet(), noToken, async () => []);
  it("landed, but the reply was lost: it is entered", async () => {
    routes(lost, () => ({ outcome: "landed", signature: "sig" }));
    expect(await ends(enter())).toEqual({ value: { sig: "sig", sponsored: true, table: false } });
  });
  it("nobody can say: the Player is told to check, and the wallet does not pay for a second one", async () => {
    routes(lost);
    const own = vi.fn(async () => "own-sig");
    w.sendBase = own;
    expect(plainError((await ends(enter())).error)).toBe(UNCONFIRMED);
    expect(own).not.toHaveBeenCalled();
  });
});

describe("the table of a join the Player paid for", () => {
  const assigned = { tx: Buffer.from("tx").toString("base64"), meta: "{}", mac: "mac" };
  const CONFIRM = "/api/sponsor/assign/confirm";
  /** The confirm route answers from this list in order, then that it is done. */
  function confirms(...answers: Reply[]) {
    let asked = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === CONFIRM) return Response.json(await (answers[asked++] ?? (() => ({ confirmed: true })))());
      return Response.json(assigned);
    });
    return () => asked;
  }
  const join = async (send: () => Promise<string>) => (await import("./sponsor-client")).assignedSend(wallet(), noToken, [], send);

  it("is asked for again after a lost reply, until the server has recorded it", async () => {
    const asked = confirms(lost, () => ({ confirmed: false }));
    expect((await ends(join(async () => "sig"))).value).toBe("sig");
    expect(asked()).toBe(3);
  });
  it("is recorded too when nobody could say whether the join landed", async () => {
    const asked = confirms();
    expect((await ends(join(async () => Promise.reject(new TxUnconfirmedError("sig"))))).error).toBeInstanceOf(TxUnconfirmedError);
    expect(asked()).toBe(1);
  });
  it("is not asked for when the join failed", async () => {
    const asked = confirms();
    await ends(join(async () => Promise.reject(new TxFailedError("sig", {}))));
    expect(asked()).toBe(0);
  });
});

/**
 * Two presses of everything that takes a Player's Gemas or money. A first one that never went out leaves nothing behind: the second
 * is really sent. A first one that did go out is never sent again.
 */
describe("pressed twice", () => {
  const THEIRS = `${Keypair.generate().publicKey.toBase58()}-3`;
  const theirs = (challenge: boolean, taken = false) => w.matches.set(THEIRS, { entry: 5, game: "block-puzzle", seat: taken ? 1 : (null as never), status: taken ? "active" : "open", challenge });
  const listed = () => (theirs(false), (w.listed = [THEIRS]));
  const pay = async (signer: never, move: "purchase" | "cash-out") => (await import("./sponsored-or-own")).sendSponsoredOrOwn(signer, noToken, async () => [], { exit: move === "cash-out", paid: { move, amount: 5n } });
  /** `lands`: what is on chain once the last transaction of this action is. */
  const actions: { name: string; press: (signer: never) => Promise<unknown>; lands: () => void; before?: () => unknown }[] = [
    { name: "open a Challenge", press: async (s) => (await flow()).createChallenge(s, 5, noToken), lands: land },
    { name: "accept a Challenge", press: async (s) => (await flow()).joinChallenge(s, THEIRS, noToken), lands: () => theirs(true, true), before: () => theirs(true) },
    { name: "Play now, opening a Match", press: async (s) => (await flow()).enterQueue(s, 5, noToken, "block-puzzle"), lands: land },
    { name: "Play now, joining a Match", press: async (s) => (await flow()).enterQueue(s, 5, noToken, "block-puzzle"), lands: () => theirs(false, true), before: listed },
    { name: "Quick play, opening a Match", press: async (s) => (await flow()).enterQuickPlay(s, 5, noToken, ["block-puzzle"]), lands: land },
    { name: "Quick play, joining a Match", press: async (s) => (await flow()).enterQuickPlay(s, 5, noToken, ["block-puzzle"]), lands: () => theirs(false, true), before: listed },
    { name: "board a Railcar", press: async (s) => (await import("./entry")).sendEntryTx(s, noToken, async () => []), lands: () => undefined },
    { name: "buy Gemas", press: (s) => pay(s, "purchase"), lands: () => undefined },
    { name: "cash out", press: (s) => pay(s, "cash-out"), lands: () => undefined },
  ];
  const closed = () => ({ ...(wallet() as object), signSerialized: async () => Promise.reject(new Error("User rejected the request.")) }) as never;
  const refuses = (path: string, status: number, body: object) => {
    const rest = fetch;
    vi.stubGlobal("fetch", async (url: string) => (url === path ? Response.json(body, { status }) : rest(url)));
  };
  /** Each makes one press fail with nothing on chain; `signer` is the wallet that press is made with. */
  const failures: { name: string; signer?: () => never; set: () => void }[] = [
    { name: "the wallet was closed", signer: closed, set: () => (routes(lost), refuses("/api/sponsor/build", 200, builtForMe)) },
    { name: "the 18+ question came first", set: () => (routes(lost), refuses("/api/sponsor/build", 403, { error: "Confirm you are 18 or older.", code: "age-required" })) },
    { name: "the server refused", set: () => (routes(lost), refuses("/api/sponsor/build", 403, { error: "Not now.", code: "refused" })) },
    { name: "too few Gemas", set: () => (routes(lost), refuses("/api/sponsor/submit", 502, { error: "Transaction failed: not enough Gemas.", code: "chain", sent: false })) },
    { name: "offline before it was sent", set: () => vi.stubGlobal("fetch", lost) },
    { name: "offline while it was sent", set: () => void routes(lost, () => ({ outcome: "expired" })) },
  ];

  describe.each(actions)("$name", ({ press, lands, before }) => {
    let sent = 0;
    const goesOut = () => (sent++, lands());
    beforeEach(() => {
      sent = 0;
      before?.();
      // The wallet that would pay instead is closed too.
      w.sendBase = async () => Promise.reject(new Error("User rejected the request."));
    });
    const works = () => {
      routes(() => (goesOut(), { signature: "second" }));
      w.sendBase = async () => (goesOut(), "own-second");
    };

    it.each(failures)("$name: the second press is sent, once", async ({ signer = wallet, set }) => {
      set();
      expect((await ends(press(signer()))).error).toBeDefined();
      expect(sent).toBe(0);
      works();
      expect((await ends(press(wallet()))).error).toBeUndefined();
      expect(sent).toBe(1);
    });

    it("the first did go out and its reply was lost: the second press sends nothing", async () => {
      routes(() => (goesOut(), (w.readable = false), lost()));
      await ends(press(wallet()));
      expect(sent).toBe(1);
      w.readable = true;
      works();
      const answer = fetch;
      vi.stubGlobal("fetch", async (url: string) => (url === "/api/sponsor/outcome" ? Response.json({ outcome: "landed", signature: "first" }) : answer(url)));
      await ends(press(wallet()));
      expect(sent).toBe(1);
    });
  });
});
