/** One kind of account a program owns, told by its 8-byte discriminator, and the data sizes this release expects for it. */
export interface Kind {
  name: string;
  discriminator: Buffer;
  /** Sizes counted on their own; an account of the kind at any other size is reported as "other size". Empty: every size is fine. */
  sizes: number[];
  /**
   * The address the account's own first bytes give (its PDA), when the kind has one. An account found anywhere else was
   * left by an earlier program: no instruction of this one accepts it, so it is counted apart and stops nothing.
   */
  addressOf?(head: Buffer): string | null;
}

/** One account of the program as a single enumeration returned it: its type and its size come from the same row. */
export interface Row {
  address: string;
  /** The account's first bytes: the discriminator and what `Kind.addressOf` reads (all of them when it is shorter). */
  head: Buffer;
  /** The length of its data. */
  size: number;
}

export interface InventoryRow {
  name: string;
  /** Accounts of the kind at their own address. */
  total: number;
  bySize: { size: number; count: number }[];
  /** Accounts of the kind whose size is none of `sizes` (0 when the kind lists no sizes). */
  otherSize: number;
  /** Accounts of the kind at another address than their bytes give (see `Kind.addressOf`); in none of the counts above. */
  oldGeneration: number;
}

export interface Inventory {
  rows: InventoryRow[];
  /** Accounts the program owns that carry none of the discriminators. */
  unknown: number;
}

/** The row carries the kind's discriminator. */
export const kindOf = (r: Row, k: Kind) => r.head.subarray(0, 8).equals(k.discriminator);
/** The row is where its own bytes say an account of the kind lives (true for a kind with no address rule). */
export const atOwnAddress = (r: Row, k: Kind) => !k.addressOf || k.addressOf(r.head) === r.address;

/** JSON-RPC as the inventory needs it: the method's `result`. */
export type RpcCall = (method: string, params: unknown[]) => Promise<unknown>;

/**
 * Every account `program` owns, from one finalized `getProgramAccounts` answer: the first `headLen` bytes and the data
 * length of each, with the slot the node answered at. One request, so every count made from it describes the same slot. Throws
 * (a hard stop) on anything that would make a count unreliable: no slot, a row with no address or size, a row another
 * program owns, or bytes that are not the account's first ones.
 */
export async function enumerate(call: RpcCall, program: string, headLen: number): Promise<{ slot: number; rows: Row[] }> {
  const res = (await call("getProgramAccounts", [program, { commitment: "finalized", encoding: "base64", dataSlice: { offset: 0, length: headLen }, withContext: true }])) as {
    context?: { slot?: number };
    value?: { pubkey?: string; account?: { data?: [string, string]; owner?: string; space?: number } }[];
  } | null;
  const slot = res?.context?.slot;
  if (!Number.isSafeInteger(slot) || !Array.isArray(res?.value)) throw new Error("the RPC answered with no slot: the accounts cannot be tied to one moment");
  const rows = res.value.map((r) => {
    if (typeof r.pubkey !== "string" || !r.account) throw new Error("the RPC returned a row with no address");
    const { owner, space, data } = r.account;
    if (owner !== program) throw new Error(`${r.pubkey} is owned by ${owner}, not by ${program}`);
    if (!Number.isSafeInteger(space)) throw new Error(`${r.pubkey}: the RPC gave no size for the account (use an RPC that returns "space")`);
    const head = Buffer.from(data?.[0] ?? "", "base64");
    if (head.length !== Math.min(headLen, space!)) throw new Error(`${r.pubkey}: ${head.length} bytes returned for a ${space}-byte account`);
    return { address: r.pubkey, head, size: space! };
  });
  return { slot: slot!, rows };
}

/**
 * Counts a program's accounts by discriminator and data size without decoding any of them, so an account the release's
 * decoders cannot read is still counted. Every number comes from the one list of `rows`: a kind's sizes add up to its total
 * by construction. Throws when the list names an account twice.
 */
export function inventory(kinds: Kind[], rows: Row[]): Inventory {
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.address)) throw new Error(`${r.address} is listed twice: the enumeration is not one consistent read`);
    seen.add(r.address);
  }
  const out: InventoryRow[] = kinds.map((k) => {
    const all = rows.filter((r) => kindOf(r, k));
    const mine = all.filter((r) => atOwnAddress(r, k));
    const bySize = k.sizes.map((size) => ({ size, count: mine.filter((r) => r.size === size).length }));
    return { name: k.name, total: mine.length, bySize, otherSize: k.sizes.length ? mine.filter((r) => !k.sizes.includes(r.size)).length : 0, oldGeneration: all.length - mine.length };
  });
  return { rows: out, unknown: rows.length - out.reduce((n, r) => n + r.total + r.oldGeneration, 0) };
}

/** Every value given for `--name`; a flag with no value after it (the end of the line, another flag, an empty string) is an error, not an absent flag. */
export function flagValues(argv: string[], name: string): string[] {
  return argv.flatMap((a, i) => {
    if (a !== `--${name}`) return [];
    const v = argv[i + 1];
    if (!v || v.startsWith("--")) throw new Error(`--${name} needs a value`);
    return [v];
  });
}

/**
 * What stops a release: a kind that must be empty and is not, or an account at a size nobody expects (both counted at
 * the kind's own address), and, when `expected.unknown` is given, a number of accounts of no known kind other than that
 * (the count an earlier run printed). An equal count shows only that the number did not change: one such account closing
 * while another opens leaves it equal, so it is a cheap alarm, not proof that nothing moved.
 */
export function blockers(inv: Inventory, mustBeEmpty: string[], expected: { unknown?: number } = {}): string[] {
  const out: string[] = [];
  for (const name of mustBeEmpty) {
    const row = inv.rows.find((r) => r.name === name);
    if (!row) out.push(`${name} is not a kind of account in the IDL`);
    else if (row.total > 0) out.push(`${row.total} ${name} left: settle or refund and close each before the upgrade`);
  }
  for (const r of inv.rows) if (r.otherSize > 0) out.push(`${r.otherSize} ${r.name} at a size other than ${r.bySize.map((s) => s.size).join(" or ")}`);
  if (expected.unknown !== undefined && inv.unknown !== expected.unknown) out.push(`${inv.unknown} account${inv.unknown === 1 ? "" : "s"} with no known discriminator, not the ${expected.unknown} counted before`);
  return out;
}
