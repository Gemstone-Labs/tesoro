/**
 * tesoro_core instructions of the paid-entry economy: buying Gemas, cashing out, opening Tournaments, opening and
 * joining Matches. Account lists come from the IDL through `coreIx`, so a renamed or reordered account fails here.
 */
import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { coreIx } from "../core-ix";
import {
  accountPda,
  authorityPda,
  configPda,
  gameRecordPda,
  inviteGatePda,
  matchPda,
  pairPda,
  poolPda,
  protectionsPda,
  sponsorPda,
  tournamentPda,
} from "./pdas";
import type { CoreConfig, WalletState } from "./state";
import { TOKEN_PROGRAM_ID, ataOf, createAtaIdempotentIx } from "./token";
import { tournamentsToOpen, type TournamentNeed, type TournamentWindow } from "./tournament";

const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const programDataOf = (game: PublicKey) => PublicKey.findProgramAddressSync([game.toBuffer()], UPGRADEABLE_LOADER)[0];

/** Opens Tournament `n` (anyone may, once `n − 1` has ended); `payer` pays its rent and its Pool's. */
export function openTournamentIx(n: bigint, payer: PublicKey, config: Pick<CoreConfig, "usdoMint">): TransactionInstruction {
  return coreIx(
    "open_tournament",
    {
      payer,
      config: configPda(),
      previous: n > 1n ? tournamentPda(n - 1n) : null,
      tournament: tournamentPda(n),
      pool: poolPda(n),
      usdo_mint: config.usdoMint,
      authority: authorityPda(),
      token_program: TOKEN_PROGRAM_ID,
      system_program: SystemProgram.programId,
    },
    { n },
  );
}

/** Most `open_tournament` one transaction carries before the instruction that needs the Tournament. */
export const MAX_OPENS_PER_TX = 3;

/**
 * The `open_tournament` instructions to prepend so the latest Tournament `need`s at `now`, and the number that is then
 * the latest. Throws when more Tournaments were missed than one transaction opens (someone must catch them up first).
 */
export function tournamentOpens(core: { config: CoreConfig | null; tournament: TournamentWindow | null }, need: TournamentNeed, payer: PublicKey, now: number): { ixs: TransactionInstruction[]; latest: bigint } {
  const config = core.config;
  if (!config) throw new Error("Tesoro isn't set up on this network yet.");
  const ns = tournamentsToOpen(core.tournament, config, now, need);
  if (ns.length > MAX_OPENS_PER_TX) throw new Error(`${ns.length} Tournaments must open first. Try again in a moment.`);
  return { ixs: ns.map((n) => openTournamentIx(n, payer, config)), latest: ns.at(-1) ?? config.latestTournament };
}

export type PayWith = "usdc" | "usdo";

export interface BuyArgs {
  wallet: PublicKey;
  /** Pays the rent of any Tournament opened first (the relayer when sponsored). */
  payer: PublicKey;
  /** Base units, whole Gemas. */
  amount: bigint;
  payWith: PayWith;
  /** The Purchase Fee the Player saw: the transaction fails if the fee in force is higher. */
  maxFeeBps: number;
  now: number;
}

/** `[open_tournament…, buy_gemas]`: the Gemas arrive in the same transaction, the rest of the payment goes to the Pool. */
export function buyGemasIxs(core: Pick<WalletState, "config" | "tournament">, a: BuyArgs): TransactionInstruction[] {
  const { ixs, latest } = tournamentOpens(core, "sells", a.payer, a.now);
  const config = core.config!;
  const account = accountPda(a.wallet);
  const buy = coreIx(
    "buy_gemas",
    {
      wallet: a.wallet,
      account,
      protections: protectionsPda(account),
      config: configPda(),
      tournament: tournamentPda(latest),
      pool: poolPda(latest),
      source: ataOf(a.wallet, a.payWith === "usdc" ? config.usdcMint : config.usdoMint),
      reserve: config.reserve,
      fee_account: config.feeAccount,
      usdo_mint: config.usdoMint,
      authority: authorityPda(),
      token_program: TOKEN_PROGRAM_ID,
    },
    { amount: a.amount, max_fee_bps: a.maxFeeBps, pay_with: a.payWith === "usdc" ? { Usdc: {} } : { Usdo: {} } },
  );
  return [...ixs, buy];
}

export interface CashOutArgs {
  wallet: PublicKey;
  /** Pays the rent of the wallet's USDC account when it is missing. */
  payer: PublicKey;
  /** USDO, base units, at least 1 USDO. */
  amount: bigint;
  /** USDC the Player saw they receive: the transaction fails below it. */
  minReceived: bigint;
}

/** `[create USDC account if missing, cash_out]`: the USDO is burned, the Reserve pays the USDC. */
export function cashOutIxs(config: CoreConfig, a: CashOutArgs): TransactionInstruction[] {
  return [
    createAtaIdempotentIx(a.payer, a.wallet, config.usdcMint),
    coreIx(
      "cash_out",
      {
        wallet: a.wallet,
        config: configPda(),
        source: ataOf(a.wallet, config.usdoMint),
        destination: ataOf(a.wallet, config.usdcMint),
        reserve: config.reserve,
        fee_account: config.feeAccount,
        usdo_mint: config.usdoMint,
        authority: authorityPda(),
        token_program: TOKEN_PROGRAM_ID,
      },
      { amount: a.amount, min_received: a.minReceived },
    ),
  ];
}

export interface EntryArgs {
  /** Pays the Match's rent (returned at close). */
  payer: PublicKey;
  /** The Player's wallet: signs the entry. */
  wallet: PublicKey;
  /** The seat key that plays this side (the wallet itself when there is none). */
  seat: PublicKey;
  game: PublicKey;
  /** Base units: one of the ladder sizes. */
  entry: bigint;
  /** A Challenge: the winner takes both entries, no TXP. Every Challenge is private. */
  private: boolean;
}

const gameAccounts = (game: PublicKey) => ({ game_record: gameRecordPda(game), game_program: game, program_data: programDataOf(game) });

/**
 * Anyone: records the build of `game` (its program's deploy slot and code hash). It does nothing when the record is current.
 * It hashes the program otherwise, so it needs the largest compute limit, and it is sent on its own: a transaction that
 * also carries a settle or an entry rolls the record back when that instruction fails.
 */
export const refreshListingIx = (game: PublicKey): TransactionInstruction => coreIx("refresh_listing", gameAccounts(game));

/**
 * Opens Match `n` (the Account's `next_match`), taking the entry from the Player's Gemas. `opponent`: the one Account that
 * may join a Challenge (core refuses anyone else); without it a Challenge is open to whoever has its link.
 */
export function openMatchIx(a: EntryArgs & { n: bigint; asset?: number; opponent?: PublicKey | null }): TransactionInstruction {
  const account = accountPda(a.wallet);
  return coreIx(
    "open_match",
    {
      payer: a.payer,
      player_authority: a.wallet,
      seat_signer: a.seat,
      config: configPda(),
      ...gameAccounts(a.game),
      player_account: account,
      protections: protectionsPda(account),
      match_state: matchPda(account, a.n),
      system_program: SystemProgram.programId,
    },
    { game: a.game, entry: a.entry, n: a.n, private: a.private, asset: a.asset ?? 0, opponent: a.opponent ?? null },
  );
}

/** Joins the Match of `opener` (an Account) number `n` on the terms the joiner accepts; a mismatch is refused. */
export function joinMatchIx(a: EntryArgs & { opener: PublicKey; n: bigint }): TransactionInstruction {
  const account = accountPda(a.wallet);
  return coreIx(
    "join_match",
    {
      payer: a.payer,
      player_authority: a.wallet,
      seat_signer: a.seat,
      config: configPda(),
      ...gameAccounts(a.game),
      player_account: account,
      protections: protectionsPda(account),
      match_state: matchPda(a.opener, a.n),
      pair: pairPda(a.opener, account),
      system_program: SystemProgram.programId,
      opener_protections: protectionsPda(a.opener),
    },
    { game: a.game, entry: a.entry, private: a.private },
  );
}

/**
 * Creates the wallet's Account. `sponsored`: the relayer `payer` pays the rent and the program repays it from the Sponsor.
 * While the Invite gate is on, the server's Invite key must co-sign (it adds itself).
 */
export function createAccountIx(wallet: PublicKey, payer: PublicKey, sponsored: boolean): TransactionInstruction {
  return coreIx("create_account", {
    authority: wallet,
    account: accountPda(wallet),
    invite_gate: inviteGatePda(),
    payer,
    sponsor: sponsored ? sponsorPda() : null,
    system_program: SystemProgram.programId,
  });
}

/** Closes a settled or refunded Match's account (anyone may); the rent goes back to `payer`, the key that paid it. */
export function closeMatchIx(caller: PublicKey, match: PublicKey, payer: PublicKey): TransactionInstruction {
  return coreIx("close_match", { caller, match_state: match, payer });
}
