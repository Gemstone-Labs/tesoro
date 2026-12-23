import { AddressLookupTableAccount, ComputeBudgetProgram, Keypair, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { assignMatchIx } from "@/server/sponsor/assign-ix";
import { planTransaction } from "@/server/sponsor/rules";
import { sponsoredInstructions } from "@/server/sponsor/service";
import { sponsorTableAddresses } from "../../../scripts/sponsor-lookup-table-plan.mjs";
import { joinMatchIx } from "./core/ix";
import { accountPda, matchPda } from "./core/pdas";
import type { GameId } from "@/lib/mock/types";
import { GAME_IDS } from "./games";
import { MAX_TX_BYTES, checkedV0 } from "./tx-size";

/**
 * A join travels with its table assignment in one packet. `join_match` names the opener's Protections since the away rule:
 * 32 more bytes that no lookup table holds (it is per Player). These are the sizes of the two real shapes, compiled against
 * the sponsor's lookup table as its rollout script plans it.
 */
const key = () => Keypair.generate().publicKey;
const [operator, relayer, wallet, seat] = [Keypair.generate(), Keypair.generate(), Keypair.generate(), Keypair.generate()];
const blockhash = key().toBase58();
const addresses = sponsorTableAddresses({ operator: operator.publicKey, relayer: relayer.publicKey, railcarTables: 2 });
const table = new AddressLookupTableAccount({ key: key(), state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses } });
const ASSIGNED: GameId[] = ["block-puzzle", "holdem", "trading-duel", "vanguard"];
/** `ASSIGN_CU` of the sponsor service. */
const ASSIGN_CU = 60_000;

function shapes(game: GameId, payer: Keypair) {
  const opener = accountPda(key());
  const join = joinMatchIx({ payer: payer.publicKey, wallet: wallet.publicKey, seat: seat.publicKey, game: GAME_IDS[game], entry: 5_000_000n, private: true, opener, n: 2n ** 40n });
  const assignment = assignMatchIx(game, { operator: operator.publicKey, match: matchPda(opener, 2n ** 40n), accountA: opener, accountB: accountPda(wallet.publicKey), pick: { generation: 65_535, index: 63, epoch: 2n ** 40n } });
  return { join, assignment };
}

const wire = (payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[], tables: AddressLookupTableAccount[]) => {
  const tx = new VersionedTransaction(checkedV0(payer.publicKey, blockhash, ixs, tables));
  tx.sign(signers);
  expect(tx.signatures.every((s) => s.some((b) => b !== 0))).toBe(true);
  return tx.serialize().length;
};

describe.each(ASSIGNED)("a %s join with its table assignment", (game) => {
  it("sponsored: the relayer pays, the wallet, the seat key and the Table operator sign", () => {
    const { join, assignment } = shapes(game, relayer);
    const plan = planTransaction([join], { relayer: relayer.publicKey, player: wallet.publicKey, isGame: (p) => p.equals(GAME_IDS[game]) });
    const bytes = wire(relayer, sponsoredInstructions({ cu: plan.cu + ASSIGN_CU, ixs: [join], assignment }), [relayer, wallet, seat, operator], [table]);
    expect(bytes).toBeLessThanOrEqual(MAX_TX_BYTES);
  });

  it("self-paid: the wallet pays, the seat key and the Table operator sign", () => {
    const { join, assignment } = shapes(game, wallet);
    const bytes = wire(wallet, [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 + ASSIGN_CU }), join, assignment], [wallet, seat, operator], [table]);
    expect(bytes).toBeLessThanOrEqual(MAX_TX_BYTES);
  });

  it("the opener's Protections is the one account of the join that the lookup table cannot hold beside the Players' own", () => {
    const { join } = shapes(game, relayer);
    const inTable = new Set(addresses.map((a: { toBase58(): string }) => a.toBase58()));
    const outside = join.keys.filter((k) => !k.isSigner && !inTable.has(k.pubkey.toBase58()));
    // the joiner's Account and Protections, the Match, the pair counter, the opener's Protections
    expect(outside).toHaveLength(5);
  });
});
