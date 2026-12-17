/**
 * Free test USDC on the test cluster: a purchase asks for what the wallet is short and the server mints it before the Player
 * signs, so anyone can buy Gemas and play without a faucet. It works only while the Config's USDC is our test mint and its
 * mint authority is the minter key this server holds: on mainnet the Config names Circle's USDC, which no key here can mint.
 * Server only.
 */
import "server-only";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { USDO } from "@/lib/chain/core/money";
import { configPda } from "@/lib/chain/core/pdas";
import { decodeConfig } from "@/lib/chain/core/state";
import { TOKEN_PROGRAM_ID, ataOf, createAtaIdempotentIx, tokenAmount } from "@/lib/chain/core/token";
import { requireDevnet, requireTestMode } from "./cluster";
import { BASE_RPC, DemoHttpError, RELAYER_MIN_LAMPORTS, chain, relayerKey, sendAndConfirm } from "./demo-advance";
import { solanaKeypair } from "./keys";
import { WindowLimiter } from "./rate-limit";
import { TOKEN_ACCOUNT_RENT } from "./sponsor/rules";

/** The most one request mints: far above any purchase a tester makes, low enough that a typo can't mint billions. */
export const MAX_TOP_UP = 10_000n * USDO;
/** New token accounts cost the relayer rent: about 1,000 new wallets a day. */
const rentPerDay = new WindowLimiter(2 * LAMPORTS_PER_SOL, 24 * 60 * 60 * 1000);

let minter: Keypair | null = null;
function minterKey(): Keypair {
  if (minter) return minter;
  try {
    return (minter = solanaKeypair("TESORO_TEST_USDC_MINTER_SECRET_KEY", "TESORO_TEST_USDC_MINTER_KEYPAIR", ".config/tesoro/test-usdc-minter.json"));
  } catch (e) {
    console.error(`[keys] TESORO_TEST_USDC_MINTER_SECRET_KEY: ${(e as Error).message}`);
    throw new DemoHttpError(503, "not-configured", "Free test USDC is not set up on this server.");
  }
}

/** SPL Token `MintTo` (instruction 7): `amount` base units of `mint` to `destination`, signed by the mint authority. */
export function mintToIx(mint: PublicKey, destination: PublicKey, authority: PublicKey, amount: bigint): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = 7;
  data.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data,
  });
}

/** The mint authority of an SPL mint account (COption<Pubkey> at offset 0), or null when it has none. */
export function mintAuthority(data: Uint8Array): PublicKey | null {
  if (data.length < 82) return null;
  const tag = new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true);
  return tag === 1 ? new PublicKey(data.subarray(4, 36)) : null;
}

/** Parses the request: a wallet address and the USDC (base units) the purchase needs. */
export function parseTopUp(raw: unknown): { wallet: PublicKey; need: bigint } {
  const body = raw as { address?: unknown; need?: unknown } | null;
  if (!body || typeof body.address !== "string" || typeof body.need !== "string" || !/^\d{1,16}$/.test(body.need)) {
    throw new DemoHttpError(400, "bad-request", "Malformed request.");
  }
  let wallet: PublicKey;
  try {
    wallet = new PublicKey(body.address);
  } catch {
    throw new DemoHttpError(400, "bad-request", "Malformed address.");
  }
  const need = BigInt(body.need);
  if (need < 1n || need > MAX_TOP_UP) throw new DemoHttpError(400, "bad-amount", "That is more test USDC than one purchase needs.");
  return { wallet, need };
}

/** Mints what `wallet` is short of `need`, creating its USDC account first when missing. Returns what was minted. */
export async function topUpTestUsdc(raw: unknown): Promise<{ minted: string; signature?: string }> {
  requireTestMode();
  await requireDevnet(BASE_RPC);
  const { wallet, need } = parseTopUp(raw);
  const { conn } = chain();
  const config = await conn.getAccountInfo(configPda());
  if (!config) throw new DemoHttpError(503, "not-set-up", "Tesoro is not set up on this network yet.");
  const usdc = decodeConfig(config.data).usdcMint;
  const ata = ataOf(wallet, usdc);
  const [mint, account] = await conn.getMultipleAccountsInfo([usdc, ata]);
  const key = minterKey();
  if (!mint || !mintAuthority(mint.data)?.equals(key.publicKey)) throw new DemoHttpError(503, "not-test-usdc", "This network's USDC is not free test USDC.");
  const short = need - tokenAmount(account);
  if (short <= 0n) return { minted: "0" };

  const relayer = relayerKey();
  if (!account && !rentPerDay.take("all", Number(TOKEN_ACCOUNT_RENT))) throw new DemoHttpError(429, "rate-limited", "Too many new wallets today. Try again tomorrow.");
  if ((await conn.getBalance(relayer.publicKey)) < RELAYER_MIN_LAMPORTS) {
    if (!account) rentPerDay.refund("all", Number(TOKEN_ACCOUNT_RENT));
    throw new DemoHttpError(503, "faucet-empty", "The test faucet is empty.");
  }
  const tx = new Transaction().add(createAtaIdempotentIx(relayer.publicKey, wallet, usdc), mintToIx(usdc, ata, key.publicKey, short));
  const signature = await sendAndConfirm(tx, [relayer, key]);
  return { minted: short.toString(), signature };
}
