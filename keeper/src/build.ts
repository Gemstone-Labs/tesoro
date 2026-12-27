import type { PublicKey } from "@solana/web3.js";
import { act, log, type Ctx } from "./act.ts";
import { refreshListingIx } from "./core-ix.ts";
import { shortKey } from "./env.ts";
import { gameRecordOf, keyOf, programDataOf } from "./kit.ts";
import { connLister, type Lister } from "./lists.ts";
import { connReader, type Reader } from "./reader.ts";
import { sendIxs, type SendOpts } from "./send.ts";

/**
 * A Game's build, as tesoro_core sees it, and the one place the keeper brings a record up to date.
 *
 * tesoro_core's GameRecord names the build it knows: the program's deploy slot, the hash of its code and a build number
 * that goes up each time other code is recorded. The loader moves the deploy slot when the program is upgraded, and also
 * when anyone extends it (zeros appended, same code). While the record names another slot than the program's, core opens,
 * joins and settles nothing for the Game: `refresh_listing` (anyone) hashes the program and records it.
 *
 * The refresh always travels alone and is confirmed before anything that depends on it is sent. Bundled with a settle it is
 * rolled back when the settle fails, which is exactly what happens after a real upgrade (the settle is refused for the new
 * build), and the record would never move. A refund that is already allowed (the Game's, the opener's, for an opener who
 * is away, past the deadline) does not read the build and is never held back for a refresh.
 */

/** One read of a Game's record and of its program's deploy slot. */
export interface GameBuild {
  game: PublicKey;
  /** The deploy slot the record names. */
  recordedSlot: bigint;
  /** The record's build number (`listing_epoch`); 0 before any build was recorded. */
  number: number;
  listedUntil: number;
  /** The deploy slot the loader reports now; null when the program cannot be read. */
  deploySlot: bigint | null;
}

/** The record names the program as it is now. */
export const buildRecorded = (g: GameBuild): boolean => g.number > 0 && g.deploySlot !== null && g.deploySlot === g.recordedSlot;

/** What is known about a Game's program compared with the build a Match opened under (`GameRecord::build_since` of tesoro_core). */
export type MatchBuild = "same" | "changed" | "not-recorded";

export function matchBuild(g: GameBuild, opened: { slot: bigint; number: number }): MatchBuild {
  if (g.deploySlot === null) return opened.slot === 0n ? "same" : "changed";
  if (g.deploySlot === opened.slot) return "same";
  if (!buildRecorded(g)) return "not-recorded";
  return g.number === opened.number ? "same" : "changed";
}

export interface BuildDeps {
  list: Lister;
  read: Reader;
  send(ixs: Parameters<typeof sendIxs>[2], opts: SendOpts): Promise<string>;
  /** The slot each Game's program was last deployed in (bytes 4..12 of its ProgramData: a sliced read); null when unreadable. */
  deploySlots(games: PublicKey[]): Promise<(bigint | null)[]>;
}

/**
 * How one Game's record stands after `recordBuilds`: `current` (nothing to do), `extended` (refreshed, same code: the Game
 * goes on as before), `upgraded` (refreshed, other code: a new build number, unlisted until the admin approves it; Matches
 * of the old build can only be refunded), `behind` (the refresh did not go through: `why`), `unreadable` (no program).
 */
export interface BuildReport {
  outcome: "current" | "extended" | "upgraded" | "behind" | "unreadable";
  build: GameBuild;
  /** The Game was listed before the refresh. */
  wasListed: boolean;
  why?: string;
}

/** The build path over the keeper's own connection: a scan for the records, a sliced read for each deploy slot. */
export const realBuildDeps = (ctx: Ctx): BuildDeps => ({
  list: connLister(ctx.conn),
  read: connReader(ctx.conn),
  send: (ixs, opts) => sendIxs(ctx.conn, ctx.payer, ixs, opts),
  deploySlots: async (games) =>
    (await ctx.conn.getMultipleAccountsInfo(games.map(programDataOf), { commitment: "confirmed", dataSlice: { offset: 4, length: 8 } })).map((info) => (info && info.data.length === 8 ? info.data.readBigUInt64LE(0) : null)),
});

type RecordFields = { game: PublicKey; listedUntil: { toString(): string }; approvedSlot: { toString(): string }; listingEpoch: number };

const buildOf = (r: RecordFields, deploySlot: bigint | null): GameBuild => ({
  game: keyOf(r.game),
  recordedSlot: BigInt(r.approvedSlot.toString()),
  number: Number(r.listingEpoch),
  listedUntil: Number(r.listedUntil.toString()),
  deploySlot,
});

/** Every registered Game's build, read once (records at another address than the Game's own are skipped). */
export async function readBuilds(ctx: Pick<Ctx, "core">, d: Pick<BuildDeps, "list" | "deploySlots">): Promise<GameBuild[]> {
  const records = (await d.list("GameRecord"))
    .map((r) => ({ pubkey: r.pubkey, fields: ctx.core.coder.accounts.decode("gameRecord", r.data) as RecordFields }))
    .filter((r) => gameRecordOf(keyOf(r.fields.game)).equals(r.pubkey));
  const slots = await d.deploySlots(records.map((r) => keyOf(r.fields.game)));
  return records.map((r, i) => buildOf(r.fields, slots[i]));
}

/**
 * Brings every registered Game's record up to its program: for each one that is behind, `refresh_listing` in a transaction
 * of its own, confirmed, then the record read again to tell an extension from an upgrade. A failure for one Game is
 * reported and does not stop the others.
 */
export async function recordBuilds(ctx: Ctx, d: BuildDeps, job: string): Promise<BuildReport[]> {
  const out: BuildReport[] = [];
  for (const before of await readBuilds(ctx, d)) {
    const wasListed = ctx.now < before.listedUntil;
    if (before.deploySlot === null) {
      out.push({ outcome: "unreadable", build: before, wasListed });
      continue;
    }
    if (buildRecorded(before)) {
      out.push({ outcome: "current", build: before, wasListed });
      continue;
    }
    const subject = `game=${shortKey(before.game)}`;
    const record = gameRecordOf(before.game);
    const ix = refreshListingIx({ gameRecord: record, game: before.game });
    // Never held back by the hourly cap: until it lands nobody can open, join or settle a Match of this Game.
    const sent = await act(ctx, job, subject, "refresh_listing (the program's deploy slot moved)", () => d.send([ix], { units: 1_400_000 }));
    if (!sent.ok) {
      out.push({ outcome: "behind", build: before, wasListed, why: sent.detail });
      continue;
    }
    // The read back is this Game's alone: when it fails the Game counts as behind for this run and the next Game is still done.
    let after: GameBuild;
    try {
      const [info] = await d.read.many([record]);
      after = info ? buildOf(ctx.core.coder.accounts.decode("gameRecord", info.data) as RecordFields, before.deploySlot) : before;
    } catch (e) {
      const why = `refresh_listing was sent but the record could not be read back: ${String((e as Error).message ?? e).split("\n")[0].slice(0, 160)}`;
      log(job, subject, `ERROR ${why}`);
      out.push({ outcome: "behind", build: before, wasListed, why });
      continue;
    }
    if (!buildRecorded(after)) {
      out.push({ outcome: "behind", build: after, wasListed, why: sent.detail === "dry-run" ? "dry run" : "the record did not move" });
      continue;
    }
    const upgraded = before.number !== 0 && after.number !== before.number;
    log(job, subject, upgraded ? "ALERT other code was deployed: build recorded, the Game is unlisted until list_game approves it" : "the program was extended or first recorded: its build is current again");
    out.push({ outcome: upgraded ? "upgraded" : "extended", build: after, wasListed });
  }
  return out;
}

export interface BuildAlert {
  key: string;
  title: string;
  detail: string;
}

/** The alert a report is worth, if any; `key` is stable per Game so it is raised once. */
export function buildAlert(r: BuildReport): BuildAlert | null {
  const id = r.build.game.toBase58();
  if (r.outcome === "upgraded") {
    return {
      key: `listing:${id}`,
      title: "A Game was upgraded",
      detail: `The program of the Game ${id} changed: its new build is recorded and it is unlisted until the admin runs list_game with the new code hash (keeper/scripts/register-game.ts --list). Matches opened under the old build can only be refunded; the safety sweep refunds them.`,
    };
  }
  if (r.outcome === "extended" && r.wasListed) {
    return { key: `listing-refreshed:${id}`, title: "A Listing was refreshed", detail: `The listed Game ${id} was deployed again with the approved code (usually someone extended its program). The Listing was refreshed.` };
  }
  if (r.outcome === "behind") {
    return {
      key: `build-behind:${id}`,
      title: "A Game's build could not be recorded",
      detail: `refresh_listing for the Game ${id} did not go through (${r.why ?? "unknown"}). Until it does the Game opens and settles nothing; refunds that are already allowed still work, and every Match is refunded at its deadline.`,
    };
  }
  return null;
}
