import { AddressLookupTableAccount, ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import nacl from "tweetnacl";
import { describe, expect, it, vi } from "vitest";
import { usdoMintPda } from "../../lib/chain/core/pdas";
import { createAtaIdempotentIx } from "../../lib/chain/core/token";
import { claimBigIxs, resolveBigIx } from "../../lib/chain/core/tournament-ix";
import { DemoHttpError } from "../request-auth";
import { cosignClaim, MAX_EXPIRY_SECS, prepareClaim, type CosignDeps } from "./cosign";
import { nullifierOf } from "./nullifier";
import { MemoryKycStore } from "./store";

const NOW = 1_800_000_000;
const SECRET = new Uint8Array(32).fill(7);
const BLOCKHASH = "11111111111111111111111111111111";

async function setUp() {
  const store = new MemoryKycStore();
  const ana = Keypair.generate();
  const sponsor = Keypair.generate();
  await store.putSession("s-ana", ana.publicKey.toBase58(), "test");
  await store.result("s-ana", "verified", "person-ana", null);
  const deps: CosignDeps = { kyc: Keypair.generate(), provider: { name: "test" }, nullifierSecret: SECRET, store, confirmNetwork: async () => undefined, kycBalance: async () => 0, now: () => NOW };
  return { deps, store, ana, sponsor };
}

type Ctx = Awaited<ReturnType<typeof setUp>>;

function claim(c: Ctx, o: { wallet?: PublicKey; payer?: PublicKey; n?: bigint; prize?: number; nullifier?: Uint8Array; expiry?: number } = {}) {
  const wallet = o.wallet ?? c.ana.publicKey;
  const n = o.n ?? 4n;
  return claimBigIxs({ n, prize: o.prize ?? 1, wallet, kyc: c.deps.kyc.publicKey, payer: o.payer ?? wallet, nullifier: o.nullifier ?? nullifierOf(SECRET, "person-ana", n), expiry: o.expiry ?? NOW + 600, usdoMint: usdoMintPda() });
}

const tx = (payer: PublicKey, ixs: TransactionInstruction[], tables: AddressLookupTableAccount[] = []) =>
  Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: BLOCKHASH, instructions: ixs }).compileToV0Message(tables)).serialize()).toString("base64");

const refusal = async (c: Ctx, raw: string) => {
  try {
    await cosignClaim(c.deps, raw);
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return "signed";
};

describe("the KYC co-sign endpoint", () => {
  it("signs a claim for the verified person, and only with its own key", async () => {
    const c = await setUp();
    const raw = tx(c.ana.publicKey, [ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ...claim(c)]);
    const out = await cosignClaim(c.deps, raw);
    const signed = VersionedTransaction.deserialize(Buffer.from(out.tx, "base64"));
    const keys = signed.message.staticAccountKeys;
    const k = keys.findIndex((x) => x.equals(c.deps.kyc.publicKey));
    expect(nacl.sign.detached.verify(signed.message.serialize(), signed.signatures[k], c.deps.kyc.publicKey.toBytes())).toBe(true);
    expect(signed.signatures[0].every((b) => b === 0)).toBe(true);
    expect(out.claim).toMatchObject({ n: 4n, prize: 1, expiry: NOW + 600 });
  });

  it("signs nothing and gives no nullifier until the server's network is confirmed", async () => {
    const c = await setUp();
    c.deps.confirmNetwork = async () => {
      throw new DemoHttpError(503, "wrong-cluster", "Not available right now.");
    };
    const issued = vi.spyOn(c.store, "nullifier");
    for (const deps of [c.deps, { ...c.deps, skipIdCheck: true }]) {
      expect(await refusal({ ...c, deps }, tx(c.ana.publicKey, claim(c)))).toBe("wrong-cluster");
      await expect(prepareClaim(deps, c.ana.publicKey.toBase58(), 4n)).rejects.toMatchObject({ code: "wrong-cluster" });
    }
    expect(issued).not.toHaveBeenCalled();
  });

  it("signs a claim whose rent a sponsor pays, without the USDO account creation", async () => {
    const c = await setUp();
    const [, only] = claim(c, { payer: c.sponsor.publicKey });
    expect(await refusal(c, tx(c.sponsor.publicKey, [only]))).toBe("signed");
  });

  it("refuses any other instruction in the transaction", async () => {
    const c = await setUp();
    const steal = SystemProgram.transfer({ fromPubkey: c.ana.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 });
    expect(await refusal(c, tx(c.ana.publicKey, [...claim(c), steal]))).toBe("other-instruction");
    expect(await refusal(c, tx(c.ana.publicKey, [...claim(c), claim(c, { prize: 2 })[1]]))).toBe("other-instruction");
    expect(await refusal(c, tx(c.ana.publicKey, [resolveBigIx(4n, 1, null), ...claim(c)]))).toBe("other-instruction");
    expect(await refusal(c, tx(c.ana.publicKey, [resolveBigIx(4n, 1, null)]))).toBe("not-for-kyc");
    expect(await refusal(c, tx(c.ana.publicKey, [ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 2 }), ...claim(c)]))).toBe("other-instruction");
    expect(await refusal(c, tx(c.ana.publicKey, [ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 }), ...claim(c)]))).toBe("other-instruction");
    const strangerAta = createAtaIdempotentIx(c.ana.publicKey, Keypair.generate().publicKey, usdoMintPda());
    expect(await refusal(c, tx(c.ana.publicKey, [strangerAta, claim(c)[1]]))).toBe("other-instruction");
  });

  it("refuses the KYC key as a payer of anything", async () => {
    const c = await setUp();
    const kyc = c.deps.kyc.publicKey;
    expect(await refusal(c, tx(kyc, claim(c)))).toBe("kyc-writable");
    expect(await refusal(c, tx(c.ana.publicKey, claim(c, { payer: kyc })))).toBe("kyc-writable");
  });

  it("refuses a claim that is not exactly the verified person's", async () => {
    const c = await setUp();
    expect(await refusal(c, tx(c.ana.publicKey, claim(c, { nullifier: nullifierOf(SECRET, "someone-else", 4n) })))).toBe("nullifier");
    expect(await refusal(c, tx(c.ana.publicKey, claim(c, { nullifier: nullifierOf(SECRET, "person-ana", 5n) })))).toBe("nullifier");
    const ben = Keypair.generate().publicKey;
    expect(await refusal(c, tx(ben, claim(c, { wallet: ben })))).toBe("not-verified");
    expect(await refusal(c, tx(c.ana.publicKey, claim(c, { expiry: NOW })))).toBe("expiry");
    expect(await refusal(c, tx(c.ana.publicKey, claim(c, { expiry: NOW + MAX_EXPIRY_SECS + 1 })))).toBe("expiry");

    // The prize paid to another USDO account than the winner's own.
    const [ata, real] = claim(c);
    const keys = real.keys.map((k, i) => (i === 8 ? { ...k, pubkey: Keypair.generate().publicKey } : k));
    expect(await refusal(c, tx(c.ana.publicKey, [ata, { ...real, keys } as TransactionInstruction]))).toBe("claim-accounts");
  });

  it("refuses lookup tables, non-transactions and anything that does not ask for its signature", async () => {
    const c = await setUp();
    const ixs = claim(c);
    const table = new AddressLookupTableAccount({ key: Keypair.generate().publicKey, state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [ixs[1].keys[3].pubkey] } });
    expect(await refusal(c, tx(c.ana.publicKey, ixs, [table]))).toBe("lookup-tables");
    expect(await refusal(c, "bm90IGEgdHg=")).toBe("malformed");
    expect(await refusal(c, tx(c.ana.publicKey, [SystemProgram.transfer({ fromPubkey: c.ana.publicKey, toPubkey: c.sponsor.publicKey, lamports: 1 })]))).toBe("not-for-kyc");
  });

  it("still signs when someone sends the KYC key SOL: it signs read-only and pays nothing", async () => {
    const c = await setUp();
    c.deps.kycBalance = async () => 1;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { tx: signed } = await cosignClaim(c.deps, tx(c.ana.publicKey, claim(c)));
    expect(VersionedTransaction.deserialize(Buffer.from(signed, "base64")).signatures.some((s) => s.some((b) => b !== 0))).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/holds SOL/));
    warn.mockRestore();
  });

  it("signs only for identities the running ID check verified: never a test identity once another provider runs", async () => {
    const c = await setUp();
    expect(await refusal({ ...c, deps: { ...c.deps, provider: { name: "real-provider" } } }, tx(c.ana.publicKey, claim(c)))).toBe("not-verified");
    await expect(prepareClaim({ ...c.deps, provider: { name: "real-provider" } }, c.ana.publicKey.toBase58(), 4n)).rejects.toMatchObject({ code: "not-verified" });
    await expect(prepareClaim({ ...c.deps, provider: null }, c.ana.publicKey.toBase58(), 4n)).rejects.toMatchObject({ code: "kyc-off" });
  });
});

describe("the identity nullifier", () => {
  it("is one per person per Tournament, the same from any of the person's wallets", async () => {
    const c = await setUp();
    const ben = Keypair.generate().publicKey.toBase58();
    await c.store.putSession("s-ben", ben, "test");
    await c.store.result("s-ben", "verified", "person-ana", null);
    const [a, b] = await Promise.all([prepareClaim(c.deps, c.ana.publicKey.toBase58(), 4n), prepareClaim(c.deps, ben, 4n)]);
    expect(a.nullifier).toBe(b.nullifier);
    expect((await prepareClaim(c.deps, ben, 5n)).nullifier).not.toBe(a.nullifier);
    expect(Buffer.from(nullifierOf(new Uint8Array(32).fill(8), "person-ana", 4n)).toString("hex")).not.toBe(a.nullifier);
  });

  it("stays the one first issued when the secret changes: the person gets no second nullifier for the Tournament", async () => {
    const c = await setUp();
    const first = await prepareClaim(c.deps, c.ana.publicKey.toBase58(), 4n);
    const rotated = { ...c.deps, nullifierSecret: new Uint8Array(32).fill(8) };
    expect((await prepareClaim(rotated, c.ana.publicKey.toBase58(), 4n)).nullifier).toBe(first.nullifier);
    const { claim: checked } = await cosignClaim(rotated, tx(c.ana.publicKey, claim(c)));
    expect(checked.n).toBe(4n);
    expect((await prepareClaim(rotated, c.ana.publicKey.toBase58(), 9n)).nullifier).toBe(Buffer.from(nullifierOf(rotated.nullifierSecret, "person-ana", 9n)).toString("hex"));
  });

  it("keeps the first person verified for a wallet", async () => {
    const c = await setUp();
    await c.store.putSession("s-again", c.ana.publicKey.toBase58(), "test");
    await c.store.result("s-again", "verified", "person-mallory", null);
    expect(await c.store.identity(c.ana.publicKey.toBase58(), "test")).toBe("person-ana");
  });
});

describe("no ID check (the test network)", () => {
  it("signs a claim for a wallet that never did a check, with the wallet as its own person, even with no provider", async () => {
    const c = await setUp();
    const deps = { ...c.deps, provider: null, skipIdCheck: true };
    const zoe = Keypair.generate();
    const prep = await prepareClaim(deps, zoe.publicKey.toBase58(), 4n);
    const nullifier = nullifierOf(SECRET, `wallet:${zoe.publicKey.toBase58()}`, 4n);
    expect(prep.nullifier).toBe(Buffer.from(nullifier).toString("hex"));
    const out = await cosignClaim(deps, tx(zoe.publicKey, claim(c, { wallet: zoe.publicKey, nullifier })));
    expect(out.claim.wallet.equals(zoe.publicKey)).toBe(true);
  });

  it("still refuses another wallet's nullifier, and two wallets are two people", async () => {
    const c = await setUp();
    const deps = { ...c.deps, provider: null, skipIdCheck: true };
    const [zoe, yan] = [Keypair.generate().publicKey, Keypair.generate().publicKey];
    const theirs = nullifierOf(SECRET, `wallet:${yan.toBase58()}`, 4n);
    expect(await refusal({ ...c, deps }, tx(zoe, claim(c, { wallet: zoe, nullifier: theirs })))).toBe("nullifier");
    const [a, b] = await Promise.all([prepareClaim(deps, zoe.toBase58(), 4n), prepareClaim(deps, yan.toBase58(), 4n)]);
    expect(a.nullifier).not.toBe(b.nullifier);
  });
});

