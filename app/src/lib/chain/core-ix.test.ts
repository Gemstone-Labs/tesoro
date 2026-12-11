import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import idl from "./idl/tesoro_core.json";
import { CORE_PROGRAM_ID, coreIx } from "./core-ix";

const k = () => Keypair.generate().publicKey;
const spec = (name: string) =>
  (idl.instructions as { name: string; discriminator: number[]; accounts: { writable?: boolean; signer?: boolean; optional?: boolean }[] }[]).find((i) => i.name === name)!;
const breakAccounts = () => ({ owner_authority: k(), owner_account: k(), protections: k(), system_program: SystemProgram.programId });

describe("coreIx", () => {
  it("orders accounts and sets flags from the IDL, and encodes arguments with the discriminator", () => {
    const ix = coreIx("set_break", breakAccounts(), { days: 7 });
    const s = spec("set_break");
    expect(ix.keys).toHaveLength(s.accounts.length);
    s.accounts.forEach((a, i) => {
      expect(ix.keys[i].isWritable).toBe(!!a.writable);
      expect(ix.keys[i].isSigner).toBe(!!a.signer);
    });
    expect([...ix.data.subarray(0, 8)]).toEqual(s.discriminator);
    // 8 disc + days u16
    expect(ix.data).toHaveLength(8 + 2);
  });

  it("stands the program id in for an optional account left out, never as signer or writable", () => {
    const ix = coreIx("create_account", { authority: k(), account: k(), invite_gate: k(), payer: k(), sponsor: null });
    const optional = spec("create_account").accounts.findIndex((a) => a.optional);
    const left = ix.keys[optional]!;
    expect(left.pubkey.equals(CORE_PROGRAM_ID)).toBe(true);
    expect([left.isSigner, left.isWritable]).toEqual([false, false]);
  });

  it("refuses a missing or unknown account by name", () => {
    expect(() => coreIx("set_break", { owner_authority: k() }, { days: 1 })).toThrow(/owner_account is missing/);
    expect(() => coreIx("set_break", { ...breakAccounts(), nope: k() }, { days: 1 })).toThrow(/no account nope/);
    expect(() => coreIx("nope", {})).toThrow(/no instruction/);
  });

  it("appends remaining accounts after the IDL's", () => {
    const extra = { pubkey: PublicKey.default, isSigner: false, isWritable: true };
    const ix = coreIx("set_break", breakAccounts(), { days: 1 }, [extra]);
    expect(ix.keys).toHaveLength(spec("set_break").accounts.length + 1);
    expect(ix.keys.at(-1)).toEqual(extra);
  });
});
