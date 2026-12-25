import "@/lib/chain/polyfill";
import { PublicKey, SystemProgram, Transaction, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { type ChainSigner } from "@/games/block-puzzle/chain";
import { getChain } from "@/lib/chain/client";
import { decodeAll } from "@/lib/chain/read";
import { accountReady, createAccountIx } from "@/lib/chain/match-flow";
import { sendSponsoredOrOwn } from "@/lib/chain/sponsored-or-own";
import { configPda, profilePda, accountPda, sponsorPda } from "@/lib/chain/core/pdas";
import { accountExists } from "@/lib/chain/read";
import { ensureSol, type GetToken } from "@/lib/chain/demo-client";
import { avatarArg, profileFromChain } from "./codec";
import type { AvatarPick, ProfileData } from "./display";

const MIN_SOL_LAMPORTS = 5_000_000;


export interface PlayerChainData {
  profile: ProfileData | null;
  /** What the Player attached to their Profile for names; null when nothing. */
  attached: { wallet: string | null };
  /** Solana wallets whose .sol name may show, best first: the one the Player attached, then the Account's own. */
  wallets: string[];
}


/** Reads the Profile and the Solana addresses of up to 50 Accounts in two lookups. */
export async function fetchPlayerChainData(accounts: PublicKey[]): Promise<PlayerChainData[]> {
  const core = getChain().core;
  const [profiles, accts] = await Promise.all([
    decodeAll(accounts.map(profilePda), (d) => core.coder.accounts.decode("profile", d)),
    decodeAll(accounts, (d) => core.coder.accounts.decode("tesoroAccount", d)),
  ]);
  return accounts.map((_, i) => {
    const a = accts[i];
    const p = profiles[i];
    const attachedKey = p ? new PublicKey(p.nameWallet) : null;
    const attachedWallet = attachedKey && !attachedKey.equals(PublicKey.default) ? attachedKey.toBase58() : null;
    const own = { wallet: a ? new PublicKey(a.authority).toBase58() : null };
    return {
      profile: profileFromChain(p),
      attached: { wallet: attachedWallet },
      wallets: [...new Set([attachedWallet, own.wallet].filter((w): w is string => w !== null))],
    };
  });
}

/** Who pays the rent of a new Profile: the wallet, or the relayer with the sponsor account repaying it (ticket 18c). */
export interface RentPayer {
  payer?: PublicKey;
  sponsored?: boolean;
}

export async function setProfileIx(authority: PublicKey, name: string, avatar: AvatarPick, pay: RentPayer = {}): Promise<TransactionInstruction> {
  const account = accountPda(authority);
  return getChain()
    .core.methods.setProfile(name, avatarArg(avatar))
    .accountsPartial({ authority, account, profile: profilePda(account), systemProgram: SystemProgram.programId, payer: pay.payer ?? authority, sponsor: pay.sponsored ? sponsorPda() : null })
    .instruction();
}


/** `set_name_wallet`: attaches `wallet` (which must co-sign the transaction) for its .sol name, or clears it. */
export async function setNameWalletIx(authority: PublicKey, wallet: PublicKey | null): Promise<TransactionInstruction> {
  const account = accountPda(authority);
  return getChain()
    .core.methods.setNameWallet()
    .accountsPartial({ authority, account, profile: profilePda(account), wallet, systemProgram: SystemProgram.programId })
    .instruction();
}


/**
 * What to do with the wallets whose names show: leave the field out to keep what is attached,
 * `null` to detach, a wallet to attach. Attaching asks that wallet to approve once.
 */
export interface WalletNames {
  solana?: ChainSigner | null;
}

/**
 * Sets the signed-in Account's Profile (and optionally the wallets whose names show). Every step is its own transaction so
 * the relayer can pay for it: the Account (when missing), the Profile. Only attaching
 * a Solana wallet's name, which that wallet must co-sign, is paid by the wallet.
 */
export async function saveProfile(
  signer: ChainSigner,
  getToken: GetToken,
  name: string,
  avatar: AvatarPick,
  wallets: WalletNames = {},
  onStep?: (s: string) => void,
): Promise<string> {
  const me = signer.publicKey;
  const base = getChain().base;
  const fund = () => onStep?.("Adding SOL for network fees");
  const hasAccount = await accountReady(signer, getToken, await accountExists(accountPda(me)));
  if (!hasAccount) {
    await ensureSol(signer, getToken, MIN_SOL_LAMPORTS, fund);
    await getChain().sendBase(signer, [await createAccountIx(me)]);
  }
  onStep?.("Saving your profile");
  const last = await sendSponsoredOrOwn(signer, getToken, async (payer, sponsored) => [await setProfileIx(me, name, avatar, { payer, sponsored })], { onFund: fund });

  if (wallets.solana === undefined) return last;

  // The attached Solana wallet co-signs, so nobody can show a name they do not own. This one the wallet pays.
  await ensureSol(signer, getToken, MIN_SOL_LAMPORTS, fund);
  onStep?.("Approve in your Solana wallet");
  const tx = new Transaction().add(await setNameWalletIx(me, wallets.solana?.publicKey ?? null));
  tx.feePayer = me;
  const { blockhash, lastValidBlockHeight } = await base.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  const cosigned = wallets.solana ? await wallets.solana.signTransaction(tx) : tx;
  return getChain().sendSigned(await signer.signTransaction(cosigned), lastValidBlockHeight);
}

/** Anchor's InstructionFallbackNotFound: the deployed program has no such instruction. */
const FALLBACK_NOT_FOUND = 101;
let liveSince = 0;

/**
 * Whether the deployed tesoro_core has `set_profile`. Simulates the instruction without signatures
 * (paid by the program admin's funded account, so a new Account needs no SOL to be asked): a program
 * that knows the instruction fails later for another reason, one that does not answers 101. Anything
 * else (a flaky RPC) counts as available, since saving will say what went wrong.
 */
export async function profilesAvailable(): Promise<boolean> {
  if (liveSince > 0) return true;
  try {
    const core = getChain().core;
    const config = configPda();
    const payer = new PublicKey((await core.account.config.fetch(config)).admin);
    const ix = await setProfileIx(payer, "Probe", { kind: "default" });
    const { blockhash } = await getChain().base.getLatestBlockhash();
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message());
    const sim = await getChain().base.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true });
    const err = sim.value.err as { InstructionError?: [number, { Custom?: number }] } | string | null;
    if (err && typeof err === "object" && err.InstructionError?.[1]?.Custom === FALLBACK_NOT_FOUND) return false;
    if (err) console.info("[identity] profile probe", JSON.stringify(err));
  } catch (e) {
    // Unknown: assume it is there.
    console.info("[identity] profile probe failed", e);
  }
  liveSince = Date.now();
  return true;
}
