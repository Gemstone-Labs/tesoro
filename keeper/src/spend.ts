import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import anchor from "@coral-xyz/anchor";
import type { Connection, PublicKey } from "@solana/web3.js";
import { Budget, type BudgetAlert, type CostOf, type SpendLine, type SpendLog } from "./act.ts";
import type { Settings } from "./env.ts";
import { stateDir } from "./history.ts";

/**
 * The keeper wallet's spending, every timer job's in one file a day. A line is only ever added, in one write, so two jobs
 * cannot erase each other's and a crash can damage no line but its own: each starts with the line break that ends the one before.
 */
export function fileSpendLog(dir: string): SpendLog {
  const fileOf = (at: number) => join(dir, `spend-${new Date(at).toISOString().slice(0, 10)}.jsonl`);
  return {
    append(line) {
      mkdirSync(dir, { recursive: true });
      appendFileSync(fileOf(line.at), `\n${JSON.stringify(line)}`);
    },
    since(at, now) {
      const lines: SpendLine[] = [];
      let damaged = 0;
      for (const path of new Set([fileOf(at), fileOf(now)])) {
        if (!existsSync(path)) continue;
        for (const text of readFileSync(path, "utf8").split("\n")) {
          if (!text) continue;
          const line = parse(text);
          if (!line) damaged++;
          else if (line.at >= at) lines.push(line);
        }
      }
      return { lines, damaged };
    },
  };
}

function parse(text: string): SpendLine | null {
  try {
    const l = JSON.parse(text) as SpendLine;
    const amount = (n: unknown) => n === undefined || (Number.isSafeInteger(n) && (n as number) >= 0);
    return Number.isSafeInteger(l.at) && typeof l.sig === "string" && amount(l.lamports) && amount(l.atMost) ? l : null;
  } catch {
    return null;
  }
}

/** What a transaction took from `payer`, from its own record: fees and rent, a failed one's fee too. */
export const costOf = (conn: Pick<Connection, "getTransaction" | "getSignatureStatuses">, payer: PublicKey): CostOf => async (sig) => {
  const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx?.meta) return (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0] ? null : "never seen";
  const i = tx.transaction.message.staticAccountKeys.findIndex((k) => k.equals(payer));
  return i < 0 ? 0 : Math.max(0, tx.meta.preBalances[i] - tx.meta.postBalances[i]);
};

/** A timer job's hourly cap. Every transaction `conn` sends is written down before it goes out. */
export function jobBudget(s: Pick<Settings, "hourlyCapLamports">, conn: Connection, payer: PublicKey, alert: BudgetAlert, dir = stateDir()): Budget {
  const budget = new Budget(s.hourlyCapLamports, { log: fileSpendLog(dir), costOf: costOf(conn, payer), alert });
  const send = conn.sendRawTransaction.bind(conn);
  conn.sendRawTransaction = async (raw, options) => {
    // A signed transaction starts with the number of signatures (one byte) and the fee payer's signature, which names it.
    await budget.sending(anchor.utils.bytes.bs58.encode(Buffer.from(raw).subarray(1, 65)));
    return send(raw, options);
  };
  return budget;
}
