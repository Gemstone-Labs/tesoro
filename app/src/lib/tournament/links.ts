import { CLUSTER } from "../cluster-settings";

/** Explorer links for a payout transaction or an account, on the cluster the app runs on. */
const devnet = CLUSTER.id !== "mainnet";
export const txLink = (sig: string) => `https://explorer.solana.com/tx/${sig}${devnet ? "?cluster=devnet" : ""}`;
export const addressLink = (addr: string) => `https://explorer.solana.com/address/${addr}${devnet ? "?cluster=devnet" : ""}`;
