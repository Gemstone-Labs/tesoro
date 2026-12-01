import { Keypair, type AccountMeta, type PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { lineOf } from "./basket-fixture";
import type { Line } from "./basket";
import { CANCEL_TICKET_BOOKS } from "./pot-store";
import { nextCancelBatch } from "./ticket";

const key = () => Keypair.generate().publicKey;
const meta = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
// one book per Source, as `booksFor` passes it when a Source has no checkpoint pages
const oneBookEach = async (sources: PublicKey[]) => sources.map(meta);

describe("cancelling a Ticket", () => {
  it("returns a 20-line, 19-Source Ticket in batches the sponsor pays for, last line first (staging, 2026-12-01)", async () => {
    const own = Array.from({ length: 18 }, key);
    const prize = key();
    // 2tbL's 1,000 entry: a 300 and a 528 line, 3, sixteen 5s, then 89 of a 181 prize line whose other 92 stayed in the spill
    const lines: Line[] = [...own.map((source, i) => lineOf({ source, amount: i < 2 ? [300n, 528n][i] : 5n })), lineOf({ source: prize, amount: 89n })];
    lines.push(lineOf({ source: prize, amount: 3n, dueAt: 9n }));
    const batch = await nextCancelBatch(lines, oneBookEach);
    expect(batch.remaining.length).toBeLessThanOrEqual(CANCEL_TICKET_BOOKS);
    // core pops from the end: the batch is the last lines, and the books cover every Source they come from
    const returned = lines.slice(-batch.maxLines);
    const covered = new Set(batch.remaining.map((m) => m.pubkey.toBase58()));
    expect(returned.every((l) => covered.has(l.source.toBase58()))).toBe(true);
    // the prize Source's two lines share one book, so 9 lines fit in 8 books
    expect(batch.maxLines).toBe(9);
  });

  it("takes every line at once when their books fit", async () => {
    const source = key();
    const lines = [lineOf({ source, amount: 5n }), lineOf({ source, amount: 7n, dueAt: 3n })];
    expect(await nextCancelBatch(lines, oneBookEach)).toMatchObject({ maxLines: 2 });
  });

  it("still sends one line when its own books exceed the limit", async () => {
    const lines = [lineOf({ source: key(), amount: 5n })];
    const pages = async () => Array.from({ length: CANCEL_TICKET_BOOKS + 1 }, () => meta(key()));
    expect(await nextCancelBatch(lines, pages)).toMatchObject({ maxLines: 1 });
  });
});
