import type { ChainSigner } from "@/games/block-puzzle/chain";

/** A wallet the person linked themselves, as opposed to the embedded wallets Tesoro creates for the Account. */
export interface LinkedWallet {
  family: "solana";
  address: string;
  /** Wallet app name as Privy reports it, e.g. "phantom". */
  client: string;
}

export type AuthStatus = "unconfigured" | "loading" | "signed-out" | "signed-in";

export interface AuthState {
  status: AuthStatus;
  email: string | null;
  /** The Account's wallet addresses (the embedded ones Privy creates for every sign-in method); null until they exist (a moment after first sign-in). */
  addresses: { solana: string | null };
  linked: LinkedWallet[];
  signOut: () => Promise<void>;
  linkWallet: (family: "solana") => void;
  /**
   * Run `action` now if signed in; otherwise open the sign-in sheet and run it once sign-in succeeds.
   * `reason` completes the sentence "Sign in to ...".
   */
  gate: (reason: string, action: () => void) => void;
  openSignIn: (reason?: string) => void;
  openAccount: () => void;
  /** Signs Solana transactions and messages with the Account's embedded wallet; null until it exists. */
  signer: ChainSigner | null;
  /** The person's own Solana wallet when one is linked and connected (Phantom, Solflare, ...). It proves a .sol name by co-signing; it never signs game moves. Null in dev mode. */
  externalSolana: ChainSigner | null;
  /** Privy access token for server routes (null when signed out or in dev-wallet mode). */
  getAccessToken: () => Promise<string | null>;
  /** Privy identity token: shows the server the wallet is this sign-in's (null when signed out or in dev-wallet mode). Ready in the same render as `signed-in`. */
  getIdentityToken: () => Promise<string | null>;
  /** True when the dev-only local Keypair wallet stands in for Privy (never in production builds). */
  devWallet: boolean;
  /** Set when creating the Account's embedded Solana wallet failed: tries again. Null otherwise. */
  retryWallet: (() => void) | null;
}
