import { createRequire } from "node:module";
import { Keypair } from "@solana/web3.js";
import { expect, it, vi } from "vitest";
import { matchPda } from "./core/pdas";

it("builds entry PDAs with Next's actual browser Buffer", () => {
  const browserBuffer = createRequire(import.meta.url)("next/dist/compiled/buffer").Buffer;
  expect(browserBuffer.prototype.writeBigUInt64LE).toBeUndefined();
  const account = Keypair.generate().publicKey;
  const nonce = 0x102030405060708n;
  const before = [matchPda(account, nonce)].map((k) => k.toBase58());
  vi.stubGlobal("Buffer", browserBuffer);
  try {
    expect([matchPda(account, nonce)].map((k) => k.toBase58())).toEqual(before);
  } finally { vi.unstubAllGlobals(); }
});
