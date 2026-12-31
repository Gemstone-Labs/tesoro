import "./polyfill";
import { ComputeBudgetProgram, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { isSeatKey, type ChainSigner } from "@/games/block-puzzle/chain";
import { TxExpiredError } from "@/games/block-puzzle/tx";
import { seatKeys } from "@/lib/seat/seat-key";
import type { GameId } from "@/lib/mock/types";
import { QUICK_PLAY_GAMES } from "@/lib/games";
import { getChain } from "./client";
import { SponsorError, sponsorStatus, sponsoredSend } from "./sponsor-client";
import { exitRelayer, sendSponsoredOrOwn } from "./sponsored-or-own";
import { MIN_SOL_LAMPORTS } from "./config";
import { ensureSol, type GetToken } from "./demo-client";
import { openEntry, joinEntry } from "./entry-flow";
import { accountPda } from "./core/pdas";
import { parseAccountKey } from "./account-key";
import { decodeAccount } from "./core/state";
import { createAccountIx as coreCreateAccountIx } from "./core/ix";
import { entryError } from "./entry-errors";
import { matchKeyOf } from "./match-id";
import { forgetQueueEntry, queueLockName, recentQueueEntry, rememberQueueEntry, withEntryLock } from "./entry-lock";
import { enterOnce, type QuickPlayEntered, type QuickPlayGame } from "./quick-play";
import { canJoinSeat, classifySend, QueueUnconfirmedError, mergeQueue, queueEntry, unknownEntry, type Entered, type MergeDeps, type Merged, type QueueDeps } from "./queue";
import { CHALLENGE_TEXT, challengeOffer, type ChallengeProblem } from "./challenge-offer";
import { fetchAccountState, fetchMatch, listLiveMatchIds, listQueueMatchIds, queueSeats, type AccountSnapshot, type ChainMatch } from "./read";
import { filterByLease, freshLeases } from "./presence";
import { isUnsettled, settleLast } from "./last-sent";
import { requireStoredAge } from "./age-client";
import { AGE_UNREAD_TEXT } from "@/lib/age";
import { BRAND } from "../brand";

export { GAME_IDS } from "./games";

/**
 * A Match is named by its opener's Account and the opener's counter: `<opener>-<n>`. The Player learns the key before
 * the transaction lands (`n` is the counter value the open will use). Challenge, Trading Duel asset and opening time
 * are fields of the Match, not bits of an id.
 */
export async function nextMatchKey(authority: PublicKey): Promise<string> {
  const account = accountPda(authority);
  const info = await getChain().base.getAccountInfo(account, "confirmed");
  return matchKeyOf({ opener: account.toBase58(), n: info ? decodeAccount(info.data).nextMatch : 0n });
}

/** What a refused or impossible entry says to the Player (plain words). */
export const entryFailure = entryError;

export { QueueUnconfirmedError, type Entered } from "./queue";

/**
 * `create_account`: the wallet's TesoroAccount. The wallet pays its rent unless `payer` is the relayer and `sponsored` is set,
 * in which case the sponsor repays the relayer in the same instruction (ticket 18c).
 */
export const createAccountIx = async (authority: PublicKey, opts: { payer?: PublicKey; sponsored?: boolean } = {}): Promise<TransactionInstruction> =>
  coreCreateAccountIx(authority, opts.payer ?? authority, !!opts.sponsored);

/**
 * Creates the Account on the sponsor's SOL when the wallet cannot pay its rent. True when it did; false means "carry on the
 * usual way" (the wallet has the SOL, the wallet cannot take part, or the server will not sponsor it: paused, over a limit,
 * one Account per user already given, or its copy can no longer land). Never throws a SponsorError: while it may still land, no second one is paid for.
 */
export async function createAccountSponsored(signer: ChainSigner, getToken: GetToken): Promise<boolean> {
  if (!signer.signSerialized) return false;
  if ((await getChain().base.getBalance(signer.publicKey)) >= MIN_SOL_LAMPORTS) return false;
  try {
    const { relayer, paused } = await sponsorStatus();
    if (paused) return false;
    await sponsoredSend(signer, getToken, [await createAccountIx(signer.publicKey, { payer: new PublicKey(relayer), sponsored: true })]);
    return true;
  } catch (e) {
    if (e instanceof SponsorError || e instanceof TxExpiredError) return false;
    throw e;
  }
}

/** Whether the wallet has its Account, creating it on the sponsor's SOL first when it has none and no SOL (see `createAccountSponsored`). */
export async function accountReady(signer: ChainSigner, getToken: GetToken, existing: boolean): Promise<boolean> {
  return existing || (await createAccountSponsored(signer, getToken));
}

/**
 * The Account exists and its state is fresh. SOL is only needed to create the Account (the Player pays that rent);
 * entering, joining and leaving are sponsored, with the Player paying only when the relayer cannot.
 */
export async function ensureReady(signer: ChainSigner, getToken: GetToken, onStep?: (s: string) => void): Promise<AccountSnapshot> {
  onStep?.("Checking your Account…");
  // Fresh: Gemas bought a moment ago are not in the cached reads yet.
  let snap = await fetchAccountState(signer.publicKey, { fresh: true });
  if (!snap.exists) {
    onStep?.(`Creating your ${BRAND.name} Account…`);
    if (!(await createAccountSponsored(signer, getToken))) {
      await ensureSol(signer, getToken, MIN_SOL_LAMPORTS);
      await getChain().sendBase(signer, [await createAccountIx(signer.publicKey)]);
    }
    snap = await fetchAccountState(signer.publicKey, { fresh: true });
  }
  return snap;
}

/** Matches of this Game the Player is still in: Open or Active and not past their refund deadline. Fresh account reads. */
export async function unfinishedMatches(me: PublicKey, game: GameId): Promise<ChainMatch[]> {
  const now = Date.now() / 1000;
  const out: ChainMatch[] = [];
  for (const id of await listLiveMatchIds(me, game)) {
    const m = await fetchMatch(id, me);
    if (!m || m.seat === null || (m.status !== "open" && m.status !== "active") || now > m.deadline) continue;
    out.push(m);
  }
  return out;
}

/** A Match that landed shows on every RPC node well within this time. */
const SHOWS_TRIES = 10;
const SHOWS_GAP_MS = 500;

/**
 * Waits for what became of this wallet's last entry when the page that sent it never learnt it (a reload, a lost reply). Until it has landed or
 * no longer can, another entry could be a second one. One that landed is waited for until its Match can be read. Resolves with that Match, or null when there is none to go back to.
 */
async function settleLastEntry(wallet: PublicKey, me: PublicKey, onStep?: (s: string) => void): Promise<string | null> {
  if (!isUnsettled("entry", wallet.toBase58())) return null;
  onStep?.("Checking your last entry…");
  const isIn = async (id: string) => (await fetchMatch(id, me))?.seat != null;
  const { result, match } = await settleLast("entry", wallet.toBase58(), undefined, isIn);
  if (result !== "landed" || !match) return null;
  for (let i = 0; i < SHOWS_TRIES; i++) {
    if (await isIn(match).catch(() => false)) return match;
    await new Promise((r) => setTimeout(r, SHOWS_GAP_MS));
  }
  throw new QueueUnconfirmedError(match, undefined);
}

/** The parts of a Queue entry that do not depend on how the entry is funded. */
export function queueDeps(signer: ChainSigner, me: PublicKey, game: GameId, entry: number, onStep?: (s: string) => void): Omit<QueueDeps, "join" | "open"> {
  const entrant = { player: me.toBase58(), funder: me.toBase58() };
  // A Match whose opener left its page gets no table: it would only hold the entry until the refund (Challenges are not in these lists).
  const present = async (ids: string[]) => filterByLease(ids, await freshLeases(ids));
  return {
    game,
    entry,
    entrant,
    listCandidates: async () => present(await listQueueMatchIds(entry, me, game)),
    waiting: async () => {
      const seats = (await queueSeats())[game].filter((s) => canJoinSeat(s, entrant));
      return (await present(seats.flatMap((s) => (s.match ? [s.match] : [])))).length;
    },
    readMatch: (id) => fetchMatch(id, me),
    unfinished: () => unfinishedMatches(me, game),
    settleLast: () => settleLastEntry(signer.publicKey, me, onStep),
    newId: () => nextMatchKey(signer.publicKey),
  };
}

/** The Queue entry for one Account: how it joins, opens and (for the merge) refunds. Never backed. */
function plainQueueDeps(signer: ChainSigner, me: PublicKey, getToken: GetToken, game: GameId, entry: number, onStep?: (s: string) => void): QueueDeps & Pick<MergeDeps, "refund" | "finish"> {
  const common = { signer, getToken, game, entry, onStep };
  return {
    ...queueDeps(signer, me, game, entry, onStep),
    join: (key) => joinEntry({ ...common, key, private: false }),
    open: (key) => openEntry({ ...common, key, private: false }),
    refund: (id) => refundMatch(signer, id, getToken),
    // a refund closes the Match in one instruction: nothing is left to finish
    finish: async () => undefined,
    onStep,
  };
}

/** The Match this browser's last entry under `lock` went into. */
const entryMemory = (lock: string): Required<Pick<QueueDeps, "recentEntry" | "rememberEntry">> => ({ recentEntry: () => recentQueueEntry(lock), rememberEntry: (id) => rememberQueueEntry(lock, id) });

/** The Queue entry of one Account in one head-to-head Game, as Quick play and Play now search it. */
function headToHead(signer: ChainSigner, me: PublicKey, getToken: GetToken, entry: number, onStep?: (s: string) => void) {
  return (game: GameId): QuickPlayGame => ({
    game,
    deps: { ...plainQueueDeps(signer, me, getToken, game, entry, onStep), ...entryMemory(queueLockName(me.toBase58(), game)) },
  });
}

/**
 * Queue (Play now): join the oldest open public Match at this entry from another Account, else open one.
 * A head-to-head Game enters through `enterOnce`, so a Match the Player already has in any head-to-head Game (a Quick play in
 * another tab included) is continued instead of entering a second one.
 */
export async function enterQueue(signer: ChainSigner, entry: number, getToken: GetToken, game: GameId = "block-puzzle", onStep?: (s: string) => void): Promise<Entered> {
  const snap = await ensureReady(signer, getToken);
  if (QUICK_PLAY_GAMES.includes(game)) return enterOnce(snap.accountKey.toBase58(), [game], headToHead(signer, snap.accountKey, getToken, entry, onStep));
  const common = { signer, getToken, game, entry, onStep };
  // One Queue entry per Account and Game at a time, across tabs and page instances; the next one finds the Match it entered (ticket 63).
  const lock = queueLockName(snap.accountKey.toBase58(), game);
  return withEntryLock(lock, async () => {
    return queueEntry({
      ...queueDeps(signer, snap.accountKey, game, entry, onStep),
      join: (key) => joinEntry({ ...common, key, private: false }),
      open: (key) => openEntry({ ...common, key, private: false }),
      ...entryMemory(lock),
      onStep,
    });
  });
}

/** Quick play: one entry in the first joinable Match across `games`, else one opened in one of them (see `quickPlay`, `enterOnce`). */
export async function enterQuickPlay(signer: ChainSigner, entry: number, getToken: GetToken, games: GameId[], onStep?: (s: string) => void): Promise<QuickPlayEntered> {
  const snap = await ensureReady(signer, getToken);
  return enterOnce(snap.accountKey.toBase58(), games, headToHead(signer, snap.accountKey, getToken, entry, onStep));
}

/** Waiting Matches whose Player could not be shown to be 18 or older, and when to look again. */
const staysPut = new Map<string, number>();
const AGE_LOOK_AGAIN_MS = 60_000;

/**
 * Before a waiting Match moves: the Account's 18+ confirmation, which the new entry needs. The page looks for an older Match every
 * few seconds and the check can take a wallet signature, so a record that could not be read is read again a minute later, and
 * a missing one, or a wallet that declined, is not asked about again for this Match.
 */
async function mayLeave(signer: ChainSigner, getToken: GetToken, match: string): Promise<void> {
  if ((staysPut.get(match) ?? 0) > Date.now()) throw new Error(AGE_UNREAD_TEXT);
  try {
    await requireStoredAge(signer, getToken);
  } catch (e) {
    staysPut.set(match, e instanceof Error && e.message === AGE_UNREAD_TEXT ? Date.now() + AGE_LOOK_AGAIN_MS : Infinity);
    throw e;
  }
}

/**
 * The Player's own waiting Queue Match, if an older open Match at the same entry has appeared: refunds this one and joins the
 * older (see `mergeQueue`). `{ moved: false }` leaves everything as it was. Throws only when a send's fate is unknown.
 */
export async function mergeIntoOlderMatch(signer: ChainSigner, getToken: GetToken, mine: ChainMatch, on: { onMove?(): void; onStep?(s: string): void } = {}): Promise<Merged> {
  const snap = await fetchAccountState(signer.publicKey, { fresh: true });
  const lock = queueLockName(snap.accountKey.toBase58(), mine.game);
  return withEntryLock(lock, async () => {
    return mergeQueue({ ...plainQueueDeps(signer, snap.accountKey, getToken, mine.game, mine.entry, on.onStep), rememberEntry: entryMemory(lock).rememberEntry, mayEnter: () => mayLeave(signer, getToken, mine.id), onMove: on.onMove }, mine);
  });
}

/**
 * Challenge: a private Match only reachable through its link (the winner takes both entries, no TXP). Resolves with the Match key.
 * `opponent` (an Account key or a wallet address): the Player it was made for; only their Account can join it. Without one,
 * whoever opens the link first can.
 *
 * Pressed again after one whose outcome this page never saw (a lost reply, a reload), it waits for that and goes on to that Challenge when it
 * is on chain, so one Challenge takes one entry. The number to open is read before that Challenge is looked for: if it lands after all, the
 * chain refuses this one.
 */
export async function createChallenge(signer: ChainSigner, entry: number, getToken: GetToken, game: GameId = "block-puzzle", onStep?: (s: string) => void, opponent?: string | null): Promise<string> {
  const invited = opponent ? parseAccountKey(opponent)?.key : undefined;
  if (opponent && !invited) throw new Error("That is not a Player's address.");
  const snap = await ensureReady(signer, getToken, onStep);
  if (invited?.equals(snap.accountKey)) throw new Error("You can't Challenge yourself.");
  onStep?.("Opening your Challenge…");
  const name = `tesoro-challenge-${snap.accountKey.toBase58()}-${game}-${entry}-${invited?.toBase58() ?? ""}`;
  return withEntryLock(name, async () => {
    const readMatch = (id: string) => fetchMatch(id, snap.accountKey);
    const waits = (m: ChainMatch | null) => m !== null && m.challenge && m.seat === 0 && m.status === "open" && m.game === game && m.entry === entry && m.invited === (invited?.toBase58() ?? null);
    const landed = await settleLastEntry(signer.publicKey, snap.accountKey, onStep);
    const next = await nextMatchKey(signer.publicKey);
    const last = landed ?? recentQueueEntry(name);
    const open = last !== null && waits(await readMatch(last));
    // A last one that never landed has the number this one gets: only the Match itself says whether there is one to go back to.
    const key = open ? last : next;
    if (!open) {
      rememberQueueEntry(name, key);
      try {
        await openEntry({ signer, getToken, game, entry, onStep, private: true, opponent: invited, key });
      } catch (e) {
        // Whatever the error says, the Match being there means the entry is in it.
        if (!waits(await readMatch(key).catch(() => null))) throw unknownEntry(key, e);
      }
    }
    forgetQueueEntry(name);
    return key;
  });
}

export class ChallengeError extends Error {
  constructor(readonly code: ChallengeProblem) {
    super(CHALLENGE_TEXT[code]);
  }
}

/** Joins a Challenge once its Player accepted it on the link's page. Already-joined participants just continue to the Match. */
export async function joinChallenge(signer: ChainSigner, key: string, getToken: GetToken): Promise<void> {
  const snap = await ensureReady(signer, getToken);
  await settleLastEntry(signer.publicKey, snap.accountKey);
  const m = await fetchMatch(key, snap.accountKey);
  const offer = challengeOffer(m);
  if (offer.kind === "gone") throw new ChallengeError(offer.problem);
  if (offer.kind === "yours" || !m) return;
  try {
    await joinEntry({ signer, getToken, game: m.game, entry: offer.entry, key, private: true });
  } catch (e) {
    const readMatch = (id: string) => fetchMatch(id, snap.accountKey);
    const r = await classifySend({ readMatch }, e, key, (now) => now.seat !== null);
    // A join that failed while this Player holds the seat: another of theirs got there first, and this is their Match.
    if (r === "landed" || (r === "failed" && (await readMatch(key).catch(() => null))?.seat != null)) return;
    throw unknownEntry(key, e);
  }
}

// ---- Match orchestration --------------------------------------------------------------------

/**
 * Opener cancels an unjoined Match (or anyone, after its refund deadline) and gets the entry back. With `getToken` the relayer
 * pays the fee and the receipt's rent first (a Player with no SOL can still get out); without it, or when the relayer cannot,
 * the wallet pays.
 */
export async function refundMatch(signer: ChainSigner, id: string, getToken?: GetToken): Promise<string> {
  // The seat key of this Match cancels it with no wallet signature; any trouble (no key on this device, the server
  // refusing) falls through to the wallet, which can always do it, and which pays when the seat key's copy can no longer land.
  let walletPays = false;
  const seat = getToken && !isSeatKey(signer) ? await seatKeys().find(id, signer.publicKey).catch(() => null) : null;
  const relayer = seat && getToken ? await exitRelayer() : null;
  if (seat && relayer && getToken) {
    try {
      return await sponsoredSend(seat, getToken, [await getChain().refundMatchIx(seat.publicKey, relayer, id)]);
    } catch (e) {
      walletPays = e instanceof TxExpiredError;
      if (!walletPays && !(e instanceof SponsorError)) throw e;
    }
  }
  return getToken
    ? sendSponsoredOrOwn(signer, getToken, async (payer, sponsored) => {
        const ix = await getChain().refundMatchIx(signer.publicKey, payer, id);
        // The server sets the compute budget of a sponsored transaction itself.
        return sponsored ? [ix] : [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ix];
      }, { walletPays, exit: true })
    : getChain().refundMatch(signer, id);
}
