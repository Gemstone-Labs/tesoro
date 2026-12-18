import { CLUSTER } from "@/lib/cluster-settings";

/** Big prizes need an ID check on mainnet only: on the test network a winner claims straight away (server/kyc/env.ts). */
export const ID_CHECK = CLUSTER.id === "mainnet";
