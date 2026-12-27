// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AnchorProvider, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, SystemProgram, type Transaction } from "@solana/web3.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import idl from "@/lib/chain/idl/holdem.json";
import { LOST_LOOK_MS, TeeSender } from "@/lib/chain/tee-sender";
import { PHASE, STATUS, TABLE_PHASE, decodeAssignment, decodeTable, type Table } from "./chain";
import { HoldemMatchView } from "./HoldemMatchView";

const mocks = vi.hoisted(() => ({ game: {} as Record<string, unknown>, signer: {} as Record<string, unknown> }));
const auth = vi.hoisted(() => ({ getAccessToken: async () => null }));
vi.mock("@/lib/auth/context", () => ({ useAuth: () => auth }));
vi.mock("@/lib/account", () => ({ useAccount: () => ({ auth: { ...auth, status: "ready", signer: mocks.signer }, refresh() {}, snapshot: null }) }));
vi.mock("@/lib/seat/useMatchSigner", () => ({ useMatchSigner: () => ({ signer: mocks.signer }) }));
vi.mock("@/lib/chain/usePresence", () => ({ useOpenerPresence() {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/chain/read", async (real) => ({ ...(await real<object>()), fetchMatch: async () => ({ status: "active", seat: 1, entry: 5, deadline: Date.now() / 1000 + 6_000, id: "m-0", opener: "ben", opponent: "ben", n: 0n, game: "holdem", running: null, sides: [null, null], challenge: false, backing: null }) }));
vi.mock("@/lib/chain/client", () => ({ getHoldem: () => mocks.game }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOT_SURE = "We’re not sure your move went through. Check the table before you act again.";
const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "../keeper/fixtures/holdem-layouts.json"), "utf8"));
const coder = new Program(idl as unknown as Idl, new AnchorProvider(new Connection("http://127.0.0.1:1"), {} as never, {})).coder.accounts;
const key = new PublicKey(new Uint8Array(32).fill(1));
const idle = decodeTable(key, coder.decode("table", Buffer.from(fixture.idle_table, "hex")));
const signer = Keypair.generate();
const soon = (secs: number) => Date.now() / 1000 + secs;

/** The rollup: `sends` and `reads` say whether its replies arrive; `takes` is what a move does to the table when it lands. */
const net = { sends: true, reads: true, table: idle, takes: null as ((t: Table) => Table) | null };
const sent = vi.fn();
/** Throws what the program says when the test has it refuse a move. */
const refuse = vi.fn(async () => {});
let root: Root;
let host: HTMLElement;

const lose = () => Promise.reject(new TypeError("Failed to fetch"));
const conn = {
  getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58() }),
  sendRawTransaction: async () => {
    if (net.takes) net.table = net.takes(net.table);
    return net.sends ? "sig" : lose();
  },
  getSignatureStatuses: async () => (net.sends ? { value: [{ err: null }] } : net.reads ? { value: [null] } : lose()),
};
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>(".hdx-btns button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").startsWith(label));
const press = (label: string) => act(async () => button(label)!.click());
const type = (k: string) => act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
const said = () => host.querySelector("[role=alert]")?.textContent ?? null;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  sent.mockClear();
  // Ana (seat 1) faces Ben's bet: 50 to call.
  const table = { ...idle, status: STATUS.live, tablePhase: TABLE_PHASE.live, handNo: 1, phase: PHASE.flop, toAct: 1, deadline: soon(30), revealOwed: false, missed: [0, 0], stacks: [900n, 950n], bets: [100n, 50n], committed: [100n, 50n], bigBlind: 100n, smallBlind: 50n, lastRaise: 100n } as unknown as Table;
  const assignment = { ...decodeAssignment(key, coder.decode("assignment", Buffer.from(fixture.assignment, "hex"))), generation: table.generation, index: table.index, epoch: table.epoch, tesoroMatch: table.tesoroMatch };
  Object.assign(net, { sends: true, reads: true, table, takes: null });
  const sender = new TeeSender(undefined, () => true);
  mocks.game = {
    readAssignment: async () => assignment,
    // As `HoldemChain.readTable`: a read that failed is null.
    readTable: async () => (net.reads ? { ...net.table } : null),
    readOwnHole: async () => null,
    claimTimeout: async () => "sig",
    act: async (p: never, _a: unknown, action: unknown) => {
      sent(action);
      await refuse();
      return sender.send(conn as never, "act", [SystemProgram.transfer({ fromPubkey: signer.publicKey, toPubkey: key, lamports: 1 })], p);
    },
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.signer = { publicKey: signer.publicKey, account: signer.publicKey, signTransaction: async <T extends Transaction>(tx: T) => (tx.sign(signer), tx) };
  await act(async () => root.render(<HoldemMatchView matchId={`${key.toBase58()}-0`} />));
  await pass(3_000);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a Hold'em move whose reply was lost", () => {
  it("landed, and Ben raised meanwhile: the buttons stay locked until a fresh read", async () => {
    expect(button("Call 50")!.disabled).toBe(false);
    Object.assign(net, { sends: false, reads: false, takes: (t: Table) => ({ ...t, bets: [300n, 100n], stacks: [700n, 900n], deadline: soon(30) }) });
    await press("Call 50");
    for (let i = 0; i < 20; i++) {
      await pass(1_000);
      await type("c");
      await act(async () => button("Call")!.click());
    }
    expect(sent).toHaveBeenCalledTimes(1);
    expect(button("Call")!.disabled).toBe(true);
    expect(said()).toBe(NOT_SURE);
    net.reads = true;
    await pass(2_000);
    // The move counted: nothing to warn about, and the button names the raise.
    expect(said()).toBeNull();
    expect(button("Call 200")!.disabled).toBe(false);
    net.sends = true;
    await press("Call 200");
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["was confirmed", (t: Table): Table => ({ ...t, bets: [300n, 100n], stacks: [700n, 900n], deadline: soon(30) }), "Your move went through. Reading the table again…"],
    ["was refused, because the clock had already ended the turn", (t: Table): Table => ({ ...t, handNo: 2, bets: [300n, 100n], missed: [0, 1], deadline: soon(30) }), "Reading the table again…"],
  ])("%s, and only the read after it fails while Ben raises: the buttons stay locked and the page says why, until the table is read", async (how, takes, says) => {
    Object.assign(net, { reads: false, takes });
    if (how !== "was confirmed") {
      net.table = takes(net.table);
      refuse.mockRejectedValueOnce(new Error("act failed: Error Message: It is not your turn."));
    }
    await press("Call 50");
    for (let i = 0; i < 10; i++) {
      await pass(1_000);
      await type("c");
      await act(async () => button("Call")!.click());
    }
    expect(sent).toHaveBeenCalledTimes(1);
    expect(button("Call")!.disabled).toBe(true);
    expect(said()).toBe(says);
    net.reads = true;
    await pass(2_000);
    expect(said()).toBeNull();
    expect(button("Call 200")!.disabled).toBe(false);
  });

  it("never arrived: the page says it is not sure, never \"try again\", and the Player can act on the table just read", async () => {
    net.sends = false;
    await press("Call 50");
    await pass(LOST_LOOK_MS + 2_000);
    expect(said()).toBe(NOT_SURE);
    // It stays there while nothing changes, through the page's own reads.
    await pass(5_000);
    expect(said()).toBe(NOT_SURE);
    expect(host.textContent).not.toMatch(/try again/i);
    expect(button("Call 50")!.disabled).toBe(false);
    Object.assign(net, { sends: true, takes: (t: Table) => ({ ...t, bets: [100n, 100n], toAct: 0, deadline: soon(30) }) });
    await press("Call 50");
    expect(said()).toBeNull();
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it("never arrived and the turn was lost to the clock: the page does not call the move made", async () => {
    Object.assign(net, { sends: false, takes: (t: Table) => ({ ...t, missed: [0, 1], toAct: 0, deadline: soon(30) }) });
    await press("Call 50");
    await pass(LOST_LOOK_MS + 2_000);
    expect(said()).toBe(NOT_SURE);
  });
});
