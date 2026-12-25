import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GAME_IDS } from "../../app/src/lib/chain/games.ts";
import anchor, { type Idl } from "@coral-xyz/anchor";
import coreIdl from "../../app/src/lib/chain/idl/tesoro_core.json" with { type: "json" };
import { PublicKey, type Keypair } from "@solana/web3.js";
import { keypairSigner, type ChainSigner } from "../../app/src/games/block-puzzle/chain.ts";
import { ageCall } from "../../app/src/lib/chain/age-client.ts";
import { requestTable, setSponsorOrigin, sponsorStatus, sponsoredSendBuilt } from "../../app/src/lib/chain/sponsor-client.ts";
import { signInto } from "../../app/src/lib/seat/seat-key.ts";
import { buyGemasIxs, cashOutIxs, createAccountIx, joinMatchIx, openMatchIx } from "../../app/src/lib/chain/core/ix.ts";
import { CORE_ID, accountPda, matchPda, pairPda, usdoMintPda } from "../../app/src/lib/chain/core/pdas.ts";
import type { WalletState } from "../../app/src/lib/chain/core/state.ts";
import { GEMA, publicWinTxp, railcarTxp } from "../../app/src/lib/tournament/rules.ts";
import { rehearsal } from "./paid-devnet.ts";

export const BOT_PURCHASES = [180n, 180n, 10n, 10n, 10n];
export const rounds = (["block-puzzle", "holdem", "trading-duel", "vanguard"] as const).flatMap(game =>
  [false, false, false, true].map(privateMatch => ({ game, privateMatch, entry: privateMatch ? 5n : 10n })),
);

/** A forecast for the rehearsal, never a substitute for reading the actual draw. */
export function botScores() {
  const txp = BOT_PURCHASES.map(() => 0n);
  rounds.forEach(({ entry, privateMatch }, i) => {
    if (!privateMatch) txp[Math.floor(i / 4) % 2] += publicWinTxp(entry)!;
  });
  railcarTxp(txp.length, 1n, 3)!.forEach((amount, i) => { txp[i + 2] += amount; });
  return txp;
}

export function configFor(state: WalletState) {
  const c = state.config;
  if (!c || !c.usdoMint.equals(usdoMintPda()) || c.purchaseFeeBps !== rehearsal.purchase_fee_bps ||
      c.cashoutFeeBps !== rehearsal.cashout_fee_bps || c.tournamentSecs !== Number(rehearsal.tournament_secs)) {
    throw new Error("Expected devnet rehearsal Config");
  }
  return c;
}

export function botPurchase(state: WalletState, wallet: PublicKey, index: number, now: number, tournament = state.tournament?.n) {
  configFor(state);
  requireOpen(state, tournament, now);
  const amount = BOT_PURCHASES[index] * GEMA;
  // A small balance can be left over from an earlier Tournament.
  if ((state.account?.gemas ?? 0n) >= amount || state.txp > 0n) return [];
  if (state.usdc < amount) throw new Error(`Bot ${index} needs ${amount / GEMA} devnet USDC`);
  return [
    ...(state.account ? [] : [createAccountIx(wallet, wallet, false)]),
    ...buyGemasIxs(state, { wallet, payer: wallet, amount, now, payWith: "usdc", maxFeeBps: rehearsal.purchase_fee_bps }),
  ];
}

const coder = new anchor.BorshAccountsCoder(coreIdl as unknown as Idl);
const PAIR_LIMIT = 20;
const PAIR_WINDOW = 86400;

/** Matches this rehearsal still pairs: `total` rounds from the first, less those already paired; a `--pair` always needs its own. */
export function pairsNeeded(total: number, paired: number, pairing: boolean) {
  if (!Number.isInteger(total) || total < 1 || total > rounds.length) throw new Error(`Rounds must be 1 to ${rounds.length}`);
  return Math.max(total - paired, pairing ? 1 : 0);
}

// PairState spans Tournaments, including the four private Matches.
export async function checkPairCapacity(
  read: (key: PublicKey) => Promise<{ owner: PublicKey; data: Buffer } | null>,
  opener: PublicKey, joiner: PublicKey, now: number, needed: number,
) {
  const info = await read(pairPda(opener, joiner));
  if (!info) return;
  if (!info.owner.equals(CORE_ID)) throw new Error("Foreign PairState");
  const pair = coder.decode("PairState", info.data);
  if (!pair.opener.equals(opener) || !pair.joiner.equals(joiner)) throw new Error("Unexpected PairState");
  const used = now < Number(pair.window_start) + PAIR_WINDOW ? pair.count : 0;
  if (PAIR_LIMIT - used < needed) {
    throw new Error(`Only ${PAIR_LIMIT - used} Matches left for this pair, need ${needed}. Use fresh wallets or wait for the 24-hour window to end.`);
  }
}

/** The wallet is its own seat: a play page with no seat key plays with the wallet. `payer` is the relayer when sponsored. */
export function botPair(players: [PublicKey, PublicKey], index: number, n = BigInt(index), payer?: PublicKey) {
  const round = rounds[index];
  const game = GAME_IDS[round.game];
  const args = (wallet: PublicKey) => ({ game, entry: round.entry * GEMA, private: round.privateMatch, wallet, payer: payer ?? wallet, seat: wallet });
  return [
    openMatchIx({ ...args(players[0]), n }),
    joinMatchIx({ ...args(players[1]), opener: accountPda(players[0]), n }),
  ];
}

export const assignmentOf = (game: keyof typeof GAME_IDS, match: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("assign"), match.toBuffer()], GAME_IDS[game])[0];

export function localApp(value: string) {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || url.href !== url.origin + "/") {
    throw new Error("Use a local development server on loopback");
  }
  return url.origin;
}

const botSigner = (kp: Keypair): ChainSigner => {
  const signer = keypairSigner(kp);
  return { ...signer, signSerialized: raw => signInto(raw, kp.publicKey, m => signer.signMessage(m)) };
};

async function waitFor(exists: (key: PublicKey) => Promise<boolean>, key: PublicKey, tries: number, waitMs: number) {
  for (let i = 0; i < tries; i++) {
    if (await exists(key)) return true;
    await new Promise(r => setTimeout(r, waitMs));
  }
  return false;
}

/** Stores the 18+ confirmation the app's server asks of every Account before it enters or buys. Once per wallet; again changes nothing. */
export async function confirmBots(origin: string, bots: Keypair[]) {
  for (const bot of bots) await ageCall("confirm", botSigner(bot), async () => null, origin);
}

/**
 * Pairs one round the way the app enters: the opener's open, then the joiner's join, each built and paid by the app's sponsor
 * (`/api/sponsor/build`, `/api/sponsor/submit`), which adds the table assignment to the join. A join that went out without one
 * asks for its table (the `table` step). `from` resumes after a crash: at the join once the open landed, at the table once the
 * join landed. Throws unless the Match has its Assignment: an untabled Match is only ever refunded.
 */
export async function sponsoredPair(o: {
  origin: string; bots: [Keypair, Keypair]; index: number; n: bigint; from: "open" | "join" | "table";
  exists: (key: PublicKey) => Promise<boolean>; tries?: number; waitMs?: number;
}) {
  const { origin, bots, index, n, exists, tries = 30, waitMs = 2_000 } = o;
  setSponsorOrigin(origin);
  const { relayer, paused } = await sponsorStatus();
  if (paused) throw new Error("The app's sponsor is paused: no sponsored join, no table. Unpause or fund the relayer first.");
  const [opener, joiner] = bots.map(botSigner);
  const getToken = async () => null;
  const [openIx, joinIx] = botPair([bots[0].publicKey, bots[1].publicKey], index, n, new PublicKey(relayer));
  const match = matchPda(accountPda(bots[0].publicKey), n);
  const table = assignmentOf(rounds[index].game, match);
  if (o.from !== "table") await confirmBots(origin, bots);
  const open = o.from === "open" ? (await sponsoredSendBuilt(opener, getToken, [openIx], { entry: false })).sig : null;
  let join: { sig: string; table: boolean } | null = null;
  if (o.from !== "table") {
    // The sponsor reads the Match before it builds the join.
    if (!(await waitFor(exists, match, tries, waitMs))) throw new Error(`Open Match ${match} not visible yet. Rerun the same --pair.`);
    join = await sponsoredSendBuilt(joiner, getToken, [joinIx], { entry: false });
  }
  if (!join || join.table) await requestTable(joiner, getToken, match, 10, waitMs);
  if (!(await waitFor(exists, table, tries, waitMs))) throw new Error(`Joined Match ${match} has no table: it will be refunded untabled. Check the app's table operator and pool.`);
  return { match, open, join: join?.sig ?? null, table };
}

export function botCashOut(state: WalletState, wallet: PublicKey) {
  const c = configFor(state);
  if (!state.usdo) return [];
  if (state.usdo < GEMA) throw new Error("Need at least one USDO");
  return cashOutIxs(c, { wallet, payer: wallet, amount: state.usdo, minReceived: state.usdo * BigInt(10_000 - c.cashoutFeeBps) / 10_000n });
}

export function tournamentNumber(value?: string, latest?: bigint) {
  const n = value === undefined ? latest : /^\d+$/.test(value) ? BigInt(value) : 0n;
  if (!n || n < 1n || n >= 1n << 64n) throw new Error("Expected a positive Tournament number");
  return n;
}

export function requireOpen(state: WalletState, n: bigint | undefined, now: number) {
  const t = state.tournament;
  if (!t || t.n !== n || now < t.start || now >= t.end) throw new Error(`Tournament ${n} is not open`);
}

export const grandClaimPath = (n: bigint, bigPaid: number) =>
  bigPaid & 1 ? null : `/tournament/claim?n=${n}&prize=0`;

export type RideIdentity = { carNo: string; table: number; match: string; matchKey: string };

/** Keep the first Match number even after the janitor closes its PDA. Share receipts between both CLIs. */
export function botRun(keys: string, wallets: PublicKey[], mint: PublicKey, n: bigint) {
  const id = createHash("sha256").update([mint, ...wallets].join(",")).digest("hex");
  const dir = join(keys, ".paid-runs", id, n.toString());
  mkdirSync(dir, { recursive: true });
  const base = join(dir, "first-match");
  const ride = join(dir, "railcar.json");
  const boarding = join(dir, "boarded.json");
  const session = (i: number) => join(keys, ".paid-runs", "kyc-" + wallets[i]);
  return {
    session: (i: number) => existsSync(session(i)) ? readFileSync(session(i), "utf8") : null,
    saveSession: (i: number, value: string) => writeFileSync(session(i), value, { mode: 0o600 }),
    ride: (): RideIdentity | null => existsSync(ride) ? JSON.parse(readFileSync(ride, "utf8")) : null,
    // The planned Match alone is never evidence of boarding.
    boarding: {
      read: (): string | null => existsSync(boarding) ? readFileSync(boarding, "utf8") : null,
      save: (proof: string) => writeFileSync(boarding, proof, { flag: "wx" }),
    },
    startRide: (car: RideIdentity) => writeFileSync(ride, JSON.stringify(car), { flag: "wx" }),
    paired(next: bigint) {
      if (!existsSync(base)) return 0;
      const count = next - BigInt(readFileSync(base, "utf8"));
      if (count < 0n) throw new Error("Opener counter precedes the recorded run");
      return Math.min(rounds.length, Number(count));
    },
    matchNumber(index: number, next: bigint) {
      if (!existsSync(base)) {
        if (index !== 0) throw new Error("Start with --pair 0 to record the opener counter");
        writeFileSync(base, String(next), { flag: "wx" });
      }
      return BigInt(readFileSync(base, "utf8")) + BigInt(index);
    },
    done: (step: string) => existsSync(join(dir, step)),
    record: (step: string, slot: number) => writeFileSync(join(dir, step), String(slot), { flag: "wx" }),
  };
}
