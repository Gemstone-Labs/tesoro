import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { MAX_TOP_UP, mintAuthority, mintToIx, parseTopUp } from "./test-usdc";
import { TOKEN_PROGRAM_ID } from "@/lib/chain/core/token";

const k = () => Keypair.generate().publicKey;

describe("parseTopUp", () => {
  const address = k().toBase58();
  it("reads a wallet and the USDC a purchase needs", () => {
    const r = parseTopUp({ address, need: "10000000" });
    expect([r.wallet.toBase58(), r.need]).toEqual([address, 10_000_000n]);
  });
  it.each([
    [null],
    [{ address }],
    [{ address, need: 10 }],
    [{ address, need: "-1" }],
    [{ address, need: "1.5" }],
    [{ address: "nope", need: "1" }],
  ])("refuses a malformed request %#", (body) => {
    expect(() => parseTopUp(body)).toThrow(/Malformed/);
  });
  it("refuses zero and more than one purchase could need", () => {
    expect(() => parseTopUp({ address, need: "0" })).toThrow(/more test USDC/);
    expect(() => parseTopUp({ address, need: (MAX_TOP_UP + 1n).toString() })).toThrow(/more test USDC/);
    expect(parseTopUp({ address, need: MAX_TOP_UP.toString() }).need).toBe(MAX_TOP_UP);
  });
});

describe("mintToIx", () => {
  it("is SPL Token MintTo: mint and account writable, the authority signs, amount u64 LE", () => {
    const [mint, dest, auth] = [k(), k(), k()];
    const ix = mintToIx(mint, dest, auth, 10_000_000n);
    expect(ix.programId.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect(ix.keys.map((x) => [x.pubkey.toBase58(), x.isSigner, x.isWritable])).toEqual([
      [mint.toBase58(), false, true],
      [dest.toBase58(), false, true],
      [auth.toBase58(), true, false],
    ]);
    expect([...ix.data]).toEqual([7, 0x80, 0x96, 0x98, 0, 0, 0, 0, 0]);
  });
});

describe("mintAuthority", () => {
  const mintData = (auth: PublicKey | null) => {
    const d = Buffer.alloc(82);
    if (auth) {
      d.writeUInt32LE(1, 0);
      auth.toBuffer().copy(d, 4);
    }
    return d;
  };
  it("reads the authority of a mint that has one, and null for a fixed supply or a non-mint", () => {
    const a = k();
    expect(mintAuthority(mintData(a))?.equals(a)).toBe(true);
    expect(mintAuthority(mintData(null))).toBeNull();
    expect(mintAuthority(Buffer.alloc(40))).toBeNull();
  });
});
