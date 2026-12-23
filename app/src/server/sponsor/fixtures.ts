/**
 * Test helpers: the instructions of the paid-entry core built by the app's own builders (lib/chain/core), so a test
 * checks the sponsor against what the app really sends, and account data encoded with the program's own IDL.
 */
import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { buyGemasIxs, cashOutIxs, createAccountIx as coreCreateAccount, joinMatchIx as coreJoin, openMatchIx as coreOpen, openTournamentIx } from "@/lib/chain/core/ix";
import { encodeWith } from "@/lib/chain/core/idl-fixture";
import { accountPda, receiptPda } from "@/lib/chain/core/pdas";
import type { CoreConfig } from "@/lib/chain/core/state";
import { CORE_ID, GAME_STEPS, type Ix } from "./rules";
import { matchIndexOf, stepKeyCount, stepSlots, type StepName } from "./game-steps";

const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);

export const key = () => Keypair.generate().publicKey;
export { accountPda };
export const u64 = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

export const toIx = (ix: TransactionInstruction): Ix => ({ programId: ix.programId, keys: ix.keys.map((k) => ({ ...k })), data: ix.data });

/** One Gema in base units, and the ladder sizes. */
export const GEMA = 1_000_000n;
export const ENTRY = 5n * GEMA;

const HOUR = 3_600;
export const T7_END = 1_800_000_000;
/** Config as it reads on a network whose latest Tournament is 7, ending at `T7_END`. */
export const config: CoreConfig = {
  usdcMint: key(),
  usdoMint: key(),
  reserve: key(),
  feeAccount: key(),
  purchaseFeeBps: 1_500,
  cashoutFeeBps: 500,
  tournamentSecs: 7 * 24 * HOUR,
  sealGraceSecs: HOUR,
  latestTournament: 7n,
};
export const core = { config, tournament: { n: 7n, start: T7_END - 7 * 24 * HOUR, end: T7_END, sealGraceSecs: HOUR, pool: 0n } };

/** Config's account data. */
export const configData = (c: CoreConfig = config): Promise<Buffer> =>
  encodeWith("Config", {
    bump: 1,
    admin: key(),
    rules_version: 2,
    usdc_mint: c.usdcMint,
    usdo_mint: c.usdoMint,
    reserve: c.reserve,
    rollover: key(),
    fee_account: c.feeAccount,
    authority_bump: 255,
    settings: {
      purchase_fee_bps: c.purchaseFeeBps,
      cashout_fee_bps: c.cashoutFeeBps,
      prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: new BN(25_000_000), max_small: 4_096 },
      max_payout_per_txp: new BN(19_000),
      tournament_secs: new BN(c.tournamentSecs),
      seal_grace_secs: new BN(c.sealGraceSecs),
      review_secs: new BN(86_400),
      claim_secs: new BN(2_592_000),
    },
    kyc_authority: key(),
    latest_tournament: new BN(c.latestTournament.toString()),
  });

/** A Player's Account (`TesoroAccount`) holding `gemas` base units. */
export const accountData = (gemas: bigint, authority = key(), nextMatch = 1n): Promise<Buffer> =>
  coder.encode("TesoroAccount", { bump: 1, authority, gemas: new BN(gemas.toString()), next_match: new BN(nextMatch.toString()), open_matches: 0 });

export interface MatchFacts {
  /** The opener's Account. */
  opener: PublicKey;
  n?: bigint;
  game: PublicKey;
  private?: boolean;
  entry?: bigint;
  asset?: number;
  stage?: "Open" | "Active" | "Closed";
  /** The two sides: Account, seat key, and when its entry started counting against an Entry Limit (0: no limit). */
  a?: { player: PublicKey; signer: PublicKey; limitFrom?: bigint };
  b?: { player: PublicKey; signer: PublicKey; limitFrom?: bigint } | null;
  tournament?: bigint;
  payer?: PublicKey;
  /** The one Account that may join it. */
  opponent?: PublicKey;
}

/** A Match's account data (`MatchState`). */
export function matchData(m: MatchFacts): Promise<Buffer> {
  const party = (p: NonNullable<MatchFacts["a"]>) => ({ player: [...p.player.toBytes()], signer: [...p.signer.toBytes()], limit_from: new BN((p.limitFrom ?? 0n).toString()) });
  return coder.encode("MatchState", {
    bump: 1,
    rules_version: 2,
    inner: {
      id: { opener: [...m.opener.toBytes()], n: new BN((m.n ?? 1n).toString()) },
      meta: { private: m.private ?? false, asset: m.asset ?? 0 },
      game: [...m.game.toBytes()],
      settle_authority: [...key().toBytes()],
      deploy_slot: new BN(10),
      entry: new BN((m.entry ?? ENTRY).toString()),
      opened_at: new BN(100),
      deadline: new BN(T7_END),
      deadline_abs: new BN(T7_END + 1),
      a: party(m.a ?? { player: m.opener, signer: m.opener }),
      b: m.b ? party(m.b) : null,
      paired_at: new BN(m.b ? 110 : 0),
      tournament: new BN((m.tournament ?? 0n).toString()),
      stage: { [m.stage ?? (m.b ? "Active" : "Open")]: {} },
      kind: null,
    },
    listing_epoch: 1,
    payer: m.payer ?? key(),
    opponent: m.opponent ?? null,
  });
}

/** `create_account` for `authority`: `relayer` pays the rent and the sponsor repays it, or (`sponsored: false`) the wallet pays. `invite` adds the Invite key's signature as the one extra account. */
export function createAccountIx(relayer: PublicKey, authority: PublicKey, opts: { sponsored?: boolean; payer?: PublicKey; invite?: PublicKey } = {}): Ix {
  const sponsored = opts.sponsored !== false;
  const ix = toIx(coreCreateAccount(authority, opts.payer ?? relayer, sponsored));
  if (opts.invite) ix.keys.push({ pubkey: opts.invite, isSigner: true, isWritable: false });
  return ix;
}

/** A complete, valid `open_match` for `authority` paid by `relayer`, with its seat key signing too. */
export function openMatchIx(relayer: PublicKey, authority: PublicKey, game: PublicKey, over: { entry?: bigint; n?: bigint; seat?: PublicKey; private?: boolean; asset?: number } = {}): Ix {
  return toIx(coreOpen({ payer: relayer, wallet: authority, seat: over.seat ?? key(), game, entry: over.entry ?? ENTRY, n: over.n ?? 1n, private: over.private ?? false, asset: over.asset }));
}

/** A complete, valid `join_match` for `authority` paid by `relayer`: the Match is `opener`'s number `n`. */
export function joinMatchIx(relayer: PublicKey, authority: PublicKey, game: PublicKey, over: { opener?: PublicKey; n?: bigint; entry?: bigint; seat?: PublicKey; private?: boolean } = {}): Ix {
  return toIx(coreJoin({ payer: relayer, wallet: authority, seat: over.seat ?? key(), game, entry: over.entry ?? ENTRY, private: over.private ?? false, opener: over.opener ?? accountPda(key()), n: over.n ?? 1n }));
}

/** `[open_tournament…, buy_gemas]` for `wallet`: `now` past the latest Tournament's end opens the next one first. */
export function buyIxs(relayer: PublicKey, wallet: PublicKey, o: { now?: number; amount?: bigint; payWith?: "usdc" | "usdo" } = {}): Ix[] {
  return buyGemasIxs(core, { wallet, payer: relayer, amount: o.amount ?? 10n * GEMA, payWith: o.payWith ?? "usdc", maxFeeBps: config.purchaseFeeBps, now: o.now ?? T7_END - 60 }).map(toIx);
}

/** `[create the USDC account?, cash_out]` for `wallet`; the relayer pays the token account's rent. */
export function cashOutIx(relayer: PublicKey, wallet: PublicKey, o: { withAccount?: boolean } = {}): Ix[] {
  const ixs = cashOutIxs(config, { wallet, payer: relayer, amount: 10n * GEMA, minReceived: 9n * GEMA }).map(toIx);
  return o.withAccount === false ? ixs.slice(1) : ixs;
}

/** `open_tournament` for Tournament `n`, the relayer paying. */
export const openTournament = (n: bigint, relayer: PublicKey): Ix => toIx(openTournamentIx(n, relayer, config));

/** `refund_match` or `close_match` for the Match `match`, built from the IDL with `relayer` as caller and payer. */
export function closeIx(name: "close_match" | "refund_match", relayer: PublicKey, match: PublicKey, over: Record<string, PublicKey> = {}): Ix {
  const def = (coreIdl as unknown as { instructions: { name: string; accounts: { name: string; writable?: boolean; signer?: boolean; optional?: boolean; address?: string }[] }[] }).instructions.find((i) => i.name === name)!;
  const keys = def.accounts.map((a) => {
    const derived: Record<string, PublicKey> = { receipt: receiptPda(match), event_authority: PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], CORE_ID)[0] };
    const given = over[a.name] ?? (a.name === "caller" || a.name === "payer" ? relayer : a.name === "match_state" ? match : (a.address ? new PublicKey(a.address) : derived[a.name]) ?? key());
    return { pubkey: given, isSigner: !!a.signer, isWritable: !!a.writable };
  });
  const disc = Buffer.from((coreIdl as unknown as { instructions: { name: string; discriminator: number[] }[] }).instructions.find((i) => i.name === name)!.discriminator);
  return { programId: CORE_ID, keys, data: disc };
}

/** A valid Game step (finalize, refund_untabled, close_assignment) with `relayer` as caller, built from the Game's IDL layout; `extras` are its remaining accounts. */
export function gameStepIx(program: PublicKey, step: StepName, match: PublicKey, relayer: PublicKey, extras: { pubkey: PublicKey; isWritable: boolean }[] = []): Ix {
  const slots = stepSlots(program, step, matchIndexOf(program, step), keysFor(program, step, match), relayer)!;
  return {
    programId: program,
    keys: [...slots.map(({ slot, expect }) => ({ pubkey: expect ?? key(), isSigner: slot.signer, isWritable: slot.writable })), ...extras.map((e) => ({ pubkey: e.pubkey, isSigner: false, isWritable: e.isWritable }))],
    data: GAME_STEPS[step].disc,
  };
}
const keysFor = (program: PublicKey, step: StepName, match: PublicKey) =>
  Array.from({ length: stepKeyCount(program, step) }, (_, i) => (i === matchIndexOf(program, step) ? match : key()));

