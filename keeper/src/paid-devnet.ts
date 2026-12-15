import { BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { createInitializeMint2Instruction, createMintToCheckedInstruction, MINT_SIZE } from "@solana/spl-token";
import { PublicKey, SystemProgram, type AccountInfo, type BlockhashWithExpiryBlockHeight, type Connection, type VersionedTransaction } from "@solana/web3.js";
import { coreIx } from "../../app/src/lib/chain/core-ix.ts";
import { openTournamentIx } from "../../app/src/lib/chain/core/ix.ts";
import { CORE_ID, authorityPda, configPda, reservePda, rolloverPda, usdoMintPda } from "../../app/src/lib/chain/core/pdas.ts";
import { UPGRADEABLE_LOADER, programDataPda } from "../../app/src/lib/chain/game-record.ts";
import { TOKEN_PROGRAM_ID, ataOf, createAtaIdempotentIx, tokenAmount } from "../../app/src/lib/chain/core/token.ts";
import { compileTx } from "../../app/src/lib/chain/tx-fit.ts";
import coreIdl from "../../app/src/lib/chain/idl/tesoro_core.json" with { type: "json" };

/** Parse human units without floating-point rounding. */
export function units(value: string, decimals: number) {
  const [whole, fraction = ""] = value.split(".");
  if (!/^\d+(\.\d+)?$/.test(value) || fraction.length > decimals) throw new Error("Invalid amount or precision");
  const amount = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (amount === 0n || amount >= 1n << 64n) throw new Error("Expected a positive u64 amount");
  return amount;
}

export function createTestUsdc(admin: PublicKey, mint: PublicKey, lamports: number) {
  return [
    SystemProgram.createAccount({ fromPubkey: admin, newAccountPubkey: mint, lamports, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
    createInitializeMint2Instruction(mint, 6, admin, null),
  ];
}

export function mintTestUsdc(admin: PublicKey, mint: PublicKey, to: PublicKey, amount: bigint) {
  return [
    createAtaIdempotentIx(admin, to, mint),
    createMintToCheckedInstruction(mint, ataOf(to, mint), admin, amount, 6),
  ];
}

// Rehearsal parameters only. All durations are seconds and USDO amounts are millionths.
export const rehearsal = {
  purchase_fee_bps: 1_500,
  cashout_fee_bps: 500,
  prize_rules: { grand_bps: 2_500, big_count: 10, big_bps: 250, small_bps: 5_000, small_prize: 25_000_000n, max_small: 4_096 },
  max_payout_per_txp: 19_000n,
  tournament_secs: 3_600n,
  seal_grace_secs: 60n,
  review_secs: 600n,
  claim_secs: 7_200n,
};

/**
 * The setup packet. With `tournament: false` it creates Config, USDO, Reserve and Rollover only, so Games can be listed
 * and the sponsor set up before the hour starts; `openFirstTournament` then starts it. Until then nothing can be bought.
 */
export function devnetSetup(admin: PublicKey, kyc: PublicKey, blockhash: string, usdc: PublicKey, { tournament = true } = {}) {
  if (kyc.equals(admin) || kyc.equals(PublicKey.default) || !PublicKey.isOnCurve(kyc.toBytes())) throw new Error("Use a separate KYC signer");
  const config = configPda();
  const usdoMint = usdoMintPda();
  return compileTx(admin, blockhash, [
    createAtaIdempotentIx(admin, admin, usdc),
    coreIx("initialize_config", {
      admin, config, authority: authorityPda(), usdc_mint: usdc, usdo_mint: usdoMint,
      reserve: reservePda(), rollover: rolloverPda(), fee_account: ataOf(admin, usdc), program_data: coreProgramData(),
    }, { settings: rehearsal, kyc_authority: kyc }),
    coreIx("set_backup_vrf", { admin, config }, { backup: { Orao: {} } }),
    ...(tournament ? [openTournamentIx(1n, admin, { usdoMint })] : []),
  ], { units: 600_000 });
}

/** Opens Tournament 1 after a `tournament: false` setup: its hour starts now. */
export function openFirstTournament(payer: PublicKey, blockhash: string) {
  return compileTx(payer, blockhash, [openTournamentIx(1n, payer, { usdoMint: usdoMintPda() })], { units: 200_000 });
}

type Info = AccountInfo<Buffer> | null;
export const coreProgramData = () => programDataPda(CORE_ID);

const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
const big = (v: { toString(): string }) => BigInt(v.toString());

/** Config's admin, KYC key, fee account and settings, in the shape `update_config` takes. */
export function readConfigSettings(info: Info) {
  if (!info || !info.owner.equals(CORE_ID)) throw new Error("Missing Config");
  const c = coder.decode("Config", info.data);
  const s = c.settings;
  const p = s.prize_rules;
  return {
    admin: (c.admin as PublicKey).toBase58(),
    kyc: (c.kyc_authority as PublicKey).toBase58(),
    feeAccount: (c.fee_account as PublicKey).toBase58(),
    settings: {
      purchase_fee_bps: s.purchase_fee_bps as number,
      cashout_fee_bps: s.cashout_fee_bps as number,
      prize_rules: { grand_bps: p.grand_bps as number, big_count: p.big_count as number, big_bps: p.big_bps as number, small_bps: p.small_bps as number, small_prize: big(p.small_prize), max_small: p.max_small as number },
      max_payout_per_txp: big(s.max_payout_per_txp),
      tournament_secs: big(s.tournament_secs),
      seal_grace_secs: big(s.seal_grace_secs),
      review_secs: big(s.review_secs),
      claim_secs: big(s.claim_secs),
    },
  };
}

/**
 * `update_config` changing only the small prize (USDO millionths): every other setting, the KYC key and the fee account are
 * Config's current ones. Tournaments opened after it use the new prize; an open Tournament keeps the rules it opened with.
 */
export function setSmallPrize(config: Info, admin: PublicKey, smallPrize: bigint, blockhash: string) {
  const c = readConfigSettings(config);
  if (c.admin !== admin.toBase58()) throw new Error(`Sign with Config's admin ${c.admin}`);
  const settings = { ...c.settings, prize_rules: { ...c.settings.prize_rules, small_prize: smallPrize } };
  return compileTx(admin, blockhash, [
    coreIx("update_config", { admin, config: configPda(), fee_account: new PublicKey(c.feeAccount) }, { settings, kyc_authority: new PublicKey(c.kyc) }),
  ], { units: 50_000 });
}

/** Only core's upgrade authority may create Config: refuse any other admin before a transaction is built. */
export function checkSetupAdmin(programData: Info, admin: PublicKey) {
  if (!programData || !programData.owner.equals(UPGRADEABLE_LOADER) || programData.data.length < 45 || programData.data.readUInt32LE(0) !== 3) {
    throw new Error("Invalid tesoro_core ProgramData account");
  }
  if (programData.data[12] !== 1) throw new Error("tesoro_core has no upgrade authority: nobody can create Config");
  const authority = new PublicKey(programData.data.subarray(13, 45));
  if (!authority.equals(admin)) throw new Error(`Setup must be signed by tesoro_core's upgrade authority ${authority.toBase58()}`);
}
export function isMint(info: Info): info is AccountInfo<Buffer> {
  return !!info && info.owner.equals(TOKEN_PROGRAM_ID) && info.data.length === 82 && info.data[44] === 6 && info.data[45] === 1;
}

/** Both accounts must come from the same RPC bank. Missing accounts must never pass as zero balances. */
export function checkReserve(account: Info, mint: Info, usdc: PublicKey) {
  const authority = authorityPda().toBuffer();
  if (!account || !account.owner.equals(TOKEN_PROGRAM_ID) || account.data.length !== 165 || account.data[108] !== 1 ||
      !account.data.subarray(0, 32).equals(usdc.toBuffer()) || !account.data.subarray(32, 64).equals(authority)) {
    throw new Error("Invalid Reserve account");
  }
  if (!isMint(mint) || mint.data.readUInt32LE(0) !== 1 || !mint.data.subarray(4, 36).equals(authority)) throw new Error("Invalid USDO mint");
  const reserve = tokenAmount(account);
  const supply = mint.data.readBigUInt64LE(36);
  if (reserve < supply) throw new Error(`Reserve ${reserve} below USDO supply ${supply}`);
  return { reserve, supply };
}

/** The confirmation context can be several slots after the transaction. Keep the signature even if confirmation fails. */
export async function sendRehearsal(
  conn: Pick<Connection, "sendTransaction" | "confirmTransaction" | "getSignatureStatus">,
  tx: VersionedTransaction,
  lifetime: BlockhashWithExpiryBlockHeight,
  action: string,
) {
  const signature = await conn.sendTransaction(tx, { preflightCommitment: "confirmed" });
  console.log("devnet", action, signature);
  const confirmation = await conn.confirmTransaction({ ...lifetime, signature }, "confirmed");
  if (confirmation.value.err) throw new Error(JSON.stringify(confirmation.value.err));
  const { value } = await conn.getSignatureStatus(signature, { searchTransactionHistory: true });
  if (!value || value.err) throw new Error("Check the recorded signature before continuing");
  console.log("transaction slot", value.slot);
  return value.slot;
}
