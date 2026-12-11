import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import coreIdl from "../idl/tesoro_core.json";

/**
 * Test fixtures for tesoro_core accounts: `encodeWith("Tournament", { n, end, ... })` encodes the account with every field the
 * test leaves out at its zero value (0, false, the default key, the first enum variant), read from the IDL. A test names only
 * what it reads, so a field the program adds later does not break it.
 */
type IdlType = string | { array: [IdlType, number] } | { defined: { name: string } } | { option: IdlType } | { vec: IdlType };
type Field = { name: string; type: IdlType } | IdlType;
interface TypeDef { name: string; type: { kind: "struct"; fields: Field[] } | { kind: "enum"; variants: { name: string }[] } }

const idl = coreIdl as unknown as { types: TypeDef[] };
const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
const NUMBERS = new Set(["u8", "i8", "u16", "i16", "u32", "i32"]);

function zero(t: IdlType): unknown {
  if (typeof t === "string") {
    if (NUMBERS.has(t)) return 0;
    if (t === "bool") return false;
    if (t === "pubkey") return PublicKey.default;
    return new BN(0);
  }
  if ("array" in t) return Array.from({ length: t.array[1] }, () => zero(t.array[0]));
  if ("option" in t) return null;
  if ("vec" in t) return [];
  const def = idl.types.find((d) => d.name === t.defined.name);
  if (!def) throw new Error(`no type ${t.defined.name} in the core IDL`);
  if (def.type.kind === "enum") return { [def.type.variants[0].name]: {} };
  const fields = def.type.fields;
  // A tuple struct lists bare types; its value is the list of its fields' values.
  if (fields.some((f) => typeof f === "string" || !("name" in f))) return fields.map((f) => zero(f as IdlType));
  return Object.fromEntries((fields as { name: string; type: IdlType }[]).map((f) => [f.name, zero(f.type)]));
}

const isStruct = (t: IdlType) =>
  typeof t === "object" && "defined" in t && idl.types.find((d) => d.name === t.defined.name)?.type.kind === "struct";

/** Encodes core account `name` with `fields` over its zero value; a nested struct given in part is merged with its zero. */
export function encodeWith(name: string, fields: Record<string, unknown>): Promise<Buffer> {
  const def = idl.types.find((d) => d.name === name);
  if (!def || def.type.kind !== "struct") throw new Error(`no account ${name} in the core IDL`);
  const merged = Object.fromEntries(
    (def.type.fields as { name: string; type: IdlType }[]).map((f) => {
      const given = fields[f.name];
      if (given === undefined) return [f.name, zero(f.type)];
      return [f.name, isStruct(f.type) ? { ...(zero(f.type) as object), ...(given as object) } : given];
    }),
  );
  return encodeAny(name, merged);
}

/** `coder.encode` writes into a 1,000-byte buffer, and a Tournament is larger: encode with the same layout into one that fits. */
function encodeAny(name: string, value: unknown): Promise<Buffer> {
  const { layout } = (coder as unknown as { accountLayouts: Map<string, { layout: { encode(v: unknown, b: Buffer): number } }> }).accountLayouts.get(name)!;
  const buffer = Buffer.alloc(64 * 1024);
  const len = layout.encode(value, buffer);
  return Promise.resolve(Buffer.concat([coder.accountDiscriminator(name), buffer.subarray(0, len)]));
}
