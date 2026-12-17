"use client";

import { createContext, useContext } from "react";
import type { AuthState } from "./types";

export const UNCONFIGURED: AuthState = {
  status: "unconfigured",
  email: null,
  addresses: { solana: null },
  linked: [],
  signOut: async () => {},
  linkWallet: () => {},
  // Without a Privy app id there is no Account to sign in to; let the action through so the demo stays usable.
  gate: (_reason, action) => action(),
  openSignIn: () => {},
  openAccount: () => {},
  signer: null,
  externalSolana: null,
  getAccessToken: async () => null,
  getIdentityToken: async () => null,
  devWallet: false,
  retryWallet: null,
};

export const AuthContext = createContext<AuthState>(UNCONFIGURED);

export function useAuth(): AuthState {
  return useContext(AuthContext);
}
