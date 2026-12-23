import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, type PublicKey } from "@solana/web3.js";
import coreIdl from "../idl/tesoro_core.json";
import { encodeWith } from "./idl-fixture";
import { accountPda, configPda, matchPda, tournamentPda } from "./pdas";

/**
 * A base-layer connection for tests of a Game's finalize or refund: it serves an Active public (or private) $5 Match that
 * Ben joined in a running Tournament 1, with Config, so `closingAccounts` can read it.
 */
const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
const k = () => Keypair.generate().publicKey;
const WEEK = 604_800;
const GRACE = 3_600;
export const now = () => Math.floor(Date.now() / 1000);

const rules = { prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: new BN(25_000_000), max_small: 4_096 }, max_payout_per_txp: new BN(19_000) };
const config = () =>
  encodeWith("Config", {
    bump: 1, admin: k(), rules_version: 2, usdc_mint: k(), usdo_mint: k(), reserve: k(), rollover: k(), fee_account: k(), authority_bump: 255,
    settings: { purchase_fee_bps: 1_500, cashout_fee_bps: 500, ...rules, tournament_secs: new BN(WEEK), seal_grace_secs: new BN(GRACE), review_secs: new BN(86_400), claim_secs: new BN(2_592_000) },
    kyc_authority: k(), latest_tournament: new BN(1),
  });
const tournament = () =>
  encodeWith("Tournament", {
    bump: 1, rules_version: 2, n: new BN(1), start: new BN(now() - 100), end: new BN(now() + WEEK),
    rules: { ...rules, seal_grace_secs: new BN(GRACE), review_secs: new BN(86_400), claim_secs: new BN(2_592_000) },
    stage: { Running: {} }, pool_bump: 254, total_txp: new BN(0),
  });

export async function world(isPrivate: boolean, matchKey?: PublicKey) {
  const [ana, ben] = [accountPda(k()), accountPda(k())];
  const side = (p: PublicKey) => ({ player: [...p.toBytes()], signer: [...k().toBytes()], limit_from: new BN(0) });
  const match = matchKey ?? matchPda(ana, 4n);
  const accounts = new Map<string, Buffer>([
    [match.toBase58(), await coder.encode("MatchState", {
      bump: 1, rules_version: 2,
      inner: { id: { opener: [...ana.toBytes()], n: new BN(4) }, meta: { private: isPrivate, asset: 0 }, game: [...k().toBytes()], settle_authority: [...k().toBytes()], deploy_slot: new BN(1), entry: new BN(5_000_000), opened_at: new BN(now() - 100), deadline: new BN(now() + 10_000), deadline_abs: new BN(now() + 20_000), a: side(ana), b: side(ben), paired_at: new BN(now() - 90), tournament: new BN(1), stage: { Active: {} }, kind: null },
      listing_epoch: 1, payer: k(), opponent: null,
    })],
    [configPda().toBase58(), await config()],
    [tournamentPda(1n).toBase58(), await tournament()],
  ]);
  const base = { getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((key) => (accounts.has(key.toBase58()) ? { data: accounts.get(key.toBase58())! } : null)) };
  const assignment = { address: k(), tesoroMatch: match, generation: 0, index: 2, epoch: 4, players: [k(), k()], signers: [k(), k()], speed: 0, startDeadline: 1300, payer: k(), asset: {} } as never;
  return { base, match, ana, ben, assignment };
}
