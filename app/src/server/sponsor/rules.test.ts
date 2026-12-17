import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, PublicKey, SystemProgram } from "@solana/web3.js";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { accountPda, closeIx, config, createAccountIx, cashOutIx, ENTRY, GEMA, gameStepIx, joinMatchIx, key, openMatchIx, openTournament, buyIxs, T7_END } from "./fixtures";
import { matchIndexOf, stepSlots } from "./game-steps";
import { CORE_ID, GAME_STEPS, MAX_CLOSING_EXTRA, PUBLIC_SETTLE_RENT, RECEIPT_RENT, ROWS, isAllowedShape, planTransaction, type Ix } from "./rules";
import { matchPda, tournamentPda } from "@/lib/chain/core/pdas";
import { GAME_IDS } from "@/lib/chain/games";

const relayer = key();
const player = key();
const game = key();
const ctx = { relayer, player, isGame: (p: { equals(o: unknown): boolean }) => p.equals(game) };
const plan = (ixs: Ix[]) => planTransaction(ixs, ctx);
const refused = (ixs: Ix[], code: string) => expect(() => plan(ixs)).toThrowError(expect.objectContaining({ code }));
/** Replaces the key at position `i` of an instruction. */
const swap = (ix: Ix, i: number, over: Partial<Ix["keys"][number]>): Ix => ({ ...ix, keys: ix.keys.map((x, j) => (j === i ? { ...x, ...over } : x)) });
const at = (name: string, account: string) => (coreIdl as unknown as { instructions: { name: string; accounts: { name: string }[] }[] }).instructions.find((i) => i.name === name)!.accounts.findIndex((a) => a.name === account);

describe("the table matches the program", () => {
  const ixs = (coreIdl as { instructions: { name: string; accounts: { name: string }[] }[] }).instructions;
  it("every row names a real instruction and real relayer slots", () => {
    for (const [name, row] of Object.entries(ROWS)) {
      const ix = ixs.find((i) => i.name === name);
      expect(ix, name).toBeTruthy();
      for (const slot of row.relayer) expect(ix!.accounts.map((a) => a.name), `${name}.${slot}`).toContain(slot);
    }
  });
  it("the sponsored set is exactly what a Player's transaction needs, and nothing the core dropped", () => {
    expect(Object.keys(ROWS).sort()).toEqual([
      "buy_gemas",
      "cash_out",
      "close_many_seat_match",
      "close_match",
      "close_seat_mark",
      "close_seat_page",
      "create_account",
      "join_many_seat_match",
      "join_match",
      "open_match",
      "open_tournament",
      "refund_many_seat_match",
      "refund_many_seat_page",
      "refund_match",
      "set_profile",
      "step_off_many_seat_match",
    ]);
  });
  it("sponsoring never covers admin, treasury or Game-owned instructions", () => {
    for (const n of ["set_sponsor", "init_sponsor", "sweep_surplus", "set_admin", "register_game", "list_game", "update_config", "settle_match", "extend_match_deadline", "initialize_config"]) expect(ROWS[n], n).toBeUndefined();
  });
});

describe("shapes", () => {
  it.each([
    [["create_account"], true],
    [["set_profile"], true],
    [["create_account", "set_profile"], false],
    [["open_match"], true],
    [["join_match"], true],
    [["close_match"], true],
    [["refund_match"], true],
    [["cash_out"], true],
    [["buy_gemas"], true],
    [["open_tournament", "buy_gemas"], true],
    [["open_tournament", "open_tournament", "open_tournament", "buy_gemas"], true],
    [["create_account", "buy_gemas"], true],
    [["create_account", "open_tournament", "buy_gemas"], true],
    [["open_tournament"], false],
    [["open_tournament", "open_tournament", "open_tournament", "open_tournament", "buy_gemas"], false],
    [["open_tournament", "open_match"], false],
    [["create_account", "open_match"], false],
    [["create_account", "cash_out"], false],
    [["open_match", "open_match"], false],
    [["buy_gemas", "buy_gemas"], false],
    [["buy_gemas", "open_tournament"], false],
    [["join_match", "refund_match"], false],
    [[], false],
  ] as [string[], boolean][])("%j is %s", (names, ok) => {
    expect(isAllowedShape(names)).toBe(ok);
  });
});

describe("an entry", () => {
  it("an open_match with the relayer as payer is an admission that fronts the Match's rent, wallet and seat key signing", () => {
    const seat = key();
    const p = plan([openMatchIx(relayer, player, game, { seat })]);
    expect(p).toMatchObject({ kind: "core", names: ["open_match"], class: "admission", noGemas: false, onboarding: false });
    expect(p.spend.refundable).toBeGreaterThan(0n);
    expect(p.signers.map((k) => k.toBase58()).sort()).toEqual([player.toBase58(), seat.toBase58()].sort());
    expect(p.seatSigners).toEqual([seat]);
    expect(p.entries).toEqual([expect.objectContaining({ name: "open_match", entry: ENTRY, account: accountPda(player), game })]);
  });
  it("a join is an admission with the pair counter for the per-pair limit", () => {
    const opener = accountPda(key());
    const ix = joinMatchIx(relayer, player, game, { opener, n: 4n });
    const p = plan([ix]);
    expect(p).toMatchObject({ names: ["join_match"], class: "admission", obligations: [matchPda(opener, 4n)] });
    expect(p.pair).toEqual(p.entries[0].pair);
    expect(p.pair).not.toBeNull();
  });
  it("a Challenge (private) opens like a Queue entry", () => {
    expect(plan([openMatchIx(relayer, player, game, { private: true })]).names).toEqual(["open_match"]);
  });
  it.each([1n, 5n, 10n])("accepts the ladder entry of %i Gemas", (gemas) => {
    expect(plan([openMatchIx(relayer, player, game, { entry: gemas * GEMA })]).entries[0].entry).toBe(gemas * GEMA);
    expect(plan([joinMatchIx(relayer, player, game, { entry: gemas * GEMA })]).entries[0].entry).toBe(gemas * GEMA);
  });
  it.each([0n, 1n, GEMA - 1n, 2n * GEMA, 100n * GEMA, 500n])("refuses an entry of %i base units: it is not on the ladder", (entry) => {
    refused([openMatchIx(relayer, player, game, { entry })], "bad-entry");
    refused([joinMatchIx(relayer, player, game, { entry })], "bad-entry");
  });
  it("pays to open a Trading Duel on SOL only: ETH, HYPE and unknown assets are refused", () => {
    for (const asset of [1, 2, 255]) refused([openMatchIx(relayer, player, GAME_IDS["trading-duel"], { asset })], "bad-asset");
    expect(plan([openMatchIx(relayer, player, GAME_IDS["trading-duel"], { asset: 0 })]).names).toEqual(["open_match"]);
  });
  it("the seat key must sign, and the wallet too: neither may stay out", () => {
    for (const name of ["player_authority", "seat_signer"]) {
      for (const make of [openMatchIx, joinMatchIx]) {
        const ix = make(relayer, player, game);
        refused([swap(ix, at(make === openMatchIx ? "open_match" : "join_match", name), { isSigner: false })], "bad-flags");
      }
    }
  });
  it("the relayer may be the payer and nothing else", () => {
    for (const make of [openMatchIx, joinMatchIx]) {
      const n = make === openMatchIx ? "open_match" : "join_match";
      for (const account of ["player_authority", "seat_signer", "player_account", "protections", "match_state", "game_program", "config"]) {
        refused([swap(make(relayer, player, game), at(n, account), { pubkey: relayer })], account === "player_authority" || account === "seat_signer" ? "relayer-in-accounts" : "relayer-in-accounts");
      }
    }
  });
  it("accounts that are not the ones the program derives", () => {
    for (const account of ["config", "game_record", "player_account", "protections", "match_state"]) {
      refused([swap(openMatchIx(relayer, player, game), at("open_match", account), { pubkey: key() })], "bad-account");
    }
    for (const account of ["config", "game_record", "player_account", "protections"]) {
      refused([swap(joinMatchIx(relayer, player, game), at("join_match", account), { pubkey: key() })], "bad-account");
    }
    refused([swap(openMatchIx(relayer, player, game), at("open_match", "system_program"), { pubkey: key() })], "bad-account");
  });
  it("an Account that belongs to another wallet", () => {
    refused([swap(openMatchIx(relayer, player, game), at("open_match", "player_account"), { pubkey: accountPda(key()) })], "bad-account");
  });
  it("accounts beyond the instruction's own, and a wrong flag", () => {
    for (const make of [openMatchIx, joinMatchIx]) {
      const many = make(relayer, player, game);
      many.keys.push({ pubkey: key(), isSigner: false, isWritable: true });
      refused([many], "bad-accounts");
    }
    const open = openMatchIx(relayer, player, game);
    refused([swap(open, at("open_match", "seat_signer"), { isWritable: true })], "bad-flags");
  });
  it("an entry travels alone", () => {
    const open = openMatchIx(relayer, player, game);
    refused([open, open], "bad-shape");
    refused([openMatchIx(relayer, player, game), joinMatchIx(relayer, player, game)], "bad-shape");
    refused([openTournament(8n, relayer), open], "bad-shape");
    refused([createAccountIx(relayer, player), open], "bad-shape");
  });
});

describe("a sponsored new Account", () => {
  const invite = key();
  it("a lone create_account with the relayer as payer and the sponsor attached is an onboarding admission", () => {
    const p = plan([createAccountIx(relayer, player)]);
    expect(p).toMatchObject({ names: ["create_account"], class: "admission", onboarding: true, invite: false, noGemas: true });
    expect(p.signers.map((k) => k.toBase58())).toEqual([player.toBase58()]);
    expect(p.spend.sunk).toBeGreaterThan(0n);
  });
  it("the wallet paying for itself is the same shape with the relayer only on the fee", () => {
    expect(plan([createAccountIx(relayer, player, { sponsored: false, payer: player })]).onboarding).toBe(true);
  });
  it("the relayer as payer without the sponsor account is refused: its rent would never come back", () => {
    refused([createAccountIx(relayer, player, { sponsored: false })], "bad-accounts");
  });
  it("the Invite key may co-sign, and only the key the server holds", () => {
    const withInvite = createAccountIx(relayer, player, { invite });
    expect(planTransaction([withInvite], { ...ctx, inviteKey: invite })).toMatchObject({ onboarding: true, invite: true });
    expect(() => planTransaction([withInvite], ctx)).toThrowError(expect.objectContaining({ code: "bad-accounts" }));
    expect(() => planTransaction([withInvite], { ...ctx, inviteKey: key() })).toThrowError(expect.objectContaining({ code: "bad-accounts" }));
    expect(() => planTransaction([createAccountIx(relayer, player, { invite: key() })], { ...ctx, inviteKey: invite })).toThrowError(expect.objectContaining({ code: "bad-accounts" }));
  });
  it("any other extra account is refused", () => {
    const ix = createAccountIx(relayer, player);
    ix.keys.push({ pubkey: key(), isSigner: false, isWritable: false });
    expect(() => planTransaction([ix], { ...ctx, inviteKey: invite })).toThrowError(expect.objectContaining({ code: "bad-accounts" }));
  });
  it("travels alone or in front of a purchase, with the same wallet", () => {
    const buy = buyIxs(relayer, player);
    expect(plan([createAccountIx(relayer, player), ...buy]).names).toEqual(["create_account", "buy_gemas"]);
    refused([createAccountIx(relayer, key()), ...buy], "bad-shape");
    refused([createAccountIx(relayer, player), createAccountIx(relayer, player)], "bad-shape");
  });
});

describe("buying Gemas", () => {
  it("a purchase is the Player's own admission that needs no Gemas and fronts no rent", () => {
    const p = plan(buyIxs(relayer, player));
    expect(p).toMatchObject({ names: ["buy_gemas"], class: "admission", noGemas: true, playerSigns: true, opens: [], onboarding: false });
    expect(p.signers).toEqual([player]);
    expect(p.spend).toEqual({ refundable: 0n, sunk: 0n });
    expect(p.buy).toMatchObject({ wallet: player, tournament: tournamentPda(7n), payWith: "usdc" });
  });
  it("paying with USDO is the same shape", () => {
    expect(plan(buyIxs(relayer, player, { payWith: "usdo" })).buy?.payWith).toBe("usdo");
  });
  it("opens the Tournaments that ended first, in order, the relayer paying their rent", () => {
    const one = plan(buyIxs(relayer, player, { now: T7_END }));
    expect(one).toMatchObject({ names: ["open_tournament", "buy_gemas"], opens: [8n] });
    expect(one.spend.sunk).toBeGreaterThan(0n);
    expect(one.buy?.tournament).toEqual(tournamentPda(8n));
    const three = plan(buyIxs(relayer, player, { now: T7_END + 2 * config.tournamentSecs }));
    expect(three).toMatchObject({ names: ["open_tournament", "open_tournament", "open_tournament", "buy_gemas"], opens: [8n, 9n, 10n] });
    expect(three.spend.sunk).toBe(3n * one.spend.sunk);
  });
  it("refuses four opens, an open out of order, and an open whose 'previous' is not the Tournament before", () => {
    const [open8, buy] = buyIxs(relayer, player, { now: T7_END });
    refused([openTournament(8n, relayer), openTournament(10n, relayer), buy], "bad-args");
    refused([openTournament(9n, relayer), openTournament(8n, relayer), buy], "bad-args");
    refused([openTournament(8n, relayer), openTournament(8n, relayer), buy], "bad-args");
    refused([swap(open8, at("open_tournament", "previous"), { pubkey: tournamentPda(3n) }), buy], "bad-account");
    refused([swap(open8, at("open_tournament", "tournament"), { pubkey: tournamentPda(9n) }), buy], "bad-account");
    refused([swap(open8, at("open_tournament", "pool"), { pubkey: key() }), buy], "bad-account");
  });
  it("Tournament 1 has no previous", () => {
    const first = openTournament(1n, relayer);
    expect(plan([first, ...buyIxs(relayer, player).slice(-1)]).opens).toEqual([1n]);
    refused([swap(first, at("open_tournament", "previous"), { pubkey: tournamentPda(1n) }), ...buyIxs(relayer, player).slice(-1)], "bad-account");
  });
  it("the wallet must sign, and the relayer may not be the wallet, a token account or anything but a Tournament's payer", () => {
    const [buy] = buyIxs(relayer, player);
    refused([swap(buy, at("buy_gemas", "wallet"), { isSigner: false })], "bad-flags");
    for (const account of ["wallet", "account", "source", "reserve", "fee_account", "pool", "tournament"]) refused([swap(buy, at("buy_gemas", account), { pubkey: relayer })], "relayer-in-accounts");
  });
  it("the Account must be the wallet's own", () => {
    const [buy] = buyIxs(relayer, player);
    refused([swap(buy, at("buy_gemas", "account"), { pubkey: accountPda(key()) })], "bad-account");
    refused([swap(buy, at("buy_gemas", "protections"), { pubkey: key() })], "bad-account");
  });
  it("an extra account", () => {
    const [buy] = buyIxs(relayer, player);
    buy.keys.push({ pubkey: key(), isSigner: false, isWritable: false });
    refused([buy], "bad-accounts");
  });
});

describe("cashing out", () => {
  it("is the Player's own exit, never paused, with only the Player signing", () => {
    const p = plan(cashOutIx(relayer, player, { withAccount: false }));
    expect(p).toMatchObject({ names: ["cash_out"], class: "exit", playerSigns: true, signers: [player] });
    expect(p.cashOut).toMatchObject({ wallet: player, ata: null });
  });
  it("may be preceded by the idempotent creation of the wallet's own USDC token account, the relayer paying its rent", () => {
    const p = plan(cashOutIx(relayer, player));
    expect(p.names).toEqual(["create_token_account", "cash_out"]);
    expect(p.cashOut?.ata).toEqual({ address: p.cashOut?.destination, mint: config.usdcMint });
    expect(p.spend.sunk).toBeGreaterThan(0n);
  });
  it("refuses a token account that is another wallet's, not the destination, not idempotent, or paid by someone else", () => {
    const [create, cash] = cashOutIx(relayer, player);
    refused([swap(create, 1, { pubkey: key() }), cash], "bad-account");
    refused([swap(create, 2, { pubkey: key() }), cash], "bad-account");
    refused([swap(create, 0, { pubkey: key() }), cash], "bad-account");
    refused([{ ...create, data: new Uint8Array([0]) }, cash], "bad-shape");
    refused([swap(create, 1, { isWritable: false }), cash], "bad-flags");
    refused([create, cash, cash], "bad-shape");
    refused([create], "bad-shape");
    const other = cashOutIx(relayer, key());
    refused([other[0], cash], "bad-account");
  });
  it("the relayer may not stand in the Player's token accounts", () => {
    const [cash] = cashOutIx(relayer, player, { withAccount: false });
    for (const account of ["wallet", "source", "destination", "reserve", "fee_account"]) refused([swap(cash, at("cash_out", account), { pubkey: relayer })], "relayer-in-accounts");
  });
});

describe("closing a Match", () => {
  it("a close_match is an exit with the relayer as caller and as the payer the rent goes back to", () => {
    const match = key();
    expect(plan([closeIx("close_match", relayer, match)])).toMatchObject({ names: ["close_match"], class: "exit", obligations: [match], signers: [] });
  });
  it("a refund_match carries the closing accounts as remaining accounts, never signing, never the relayer", () => {
    const match = key();
    const ix = closeIx("refund_match", relayer, match);
    for (let i = 0; i < MAX_CLOSING_EXTRA; i++) ix.keys.push({ pubkey: key(), isSigner: false, isWritable: i % 2 === 0 });
    const p = plan([ix]);
    expect(p).toMatchObject({ names: ["refund_match"], class: "exit", spend: { refundable: RECEIPT_RENT } });
    expect(p.closes?.extras).toHaveLength(MAX_CLOSING_EXTRA);
    ix.keys.push({ pubkey: key(), isSigner: false, isWritable: true });
    refused([ix], "bad-accounts");
    ix.keys.pop();
    ix.keys[ix.keys.length - 1] = { pubkey: key(), isSigner: true, isWritable: true };
    refused([ix], "bad-accounts");
    ix.keys[ix.keys.length - 1] = { pubkey: relayer, isSigner: false, isWritable: true };
    refused([ix], "bad-accounts");
  });
  it("close_match takes no remaining account", () => {
    const ix = closeIx("close_match", relayer, key());
    ix.keys.push({ pubkey: key(), isSigner: false, isWritable: false });
    refused([ix], "bad-accounts");
  });
  it("the relayer may be the caller (and the payer, for a close), nowhere else", () => {
    expect(plan([closeIx("refund_match", relayer, key())]).names).toEqual(["refund_match"]);
    refused([swap(closeIx("refund_match", relayer, key()), at("refund_match", "match_state"), { pubkey: relayer })], "relayer-in-accounts");
    refused([swap(closeIx("refund_match", relayer, key()), at("refund_match", "game_program"), { pubkey: relayer })], "relayer-in-accounts");
    refused([swap(closeIx("close_match", relayer, key()), at("close_match", "match_state"), { pubkey: relayer })], "relayer-in-accounts");
  });
  it("a Player may be the caller of their own refund, the relayer paying the receipt", () => {
    expect(plan([closeIx("refund_match", relayer, key(), { caller: player })])).toMatchObject({ names: ["refund_match"], signers: [player] });
  });
  it("the receipt must be the Match's", () => {
    refused([closeIx("refund_match", relayer, key(), { receipt: key() })], "bad-account");
  });
});

describe("a listed Game's permissionless steps with the relayer as caller (the winner pays no SOL)", () => {
  const BURST = new PublicKey("5WVV5k7ZrLP4LQ6mTpToLppF41cq2kasmW2bTnXVo7dj");
  const GAMES = [BURST, new PublicKey("CjhY1WkwetHYx56uvqRGGA3XuyShXrALSZkB3GjVusbE"), new PublicKey("CNETsX9Gc78iApRNiGyAtiERKiHeD1yhHS8MwrfBAYyj"), new PublicKey("TS3iowavNFV2pMUrHcbmGNC9SW2Vv54i52DqjKebYKH")];
  const STEPS = ["finalize", "refund_untabled", "close_assignment"] as const;
  const planFor = (ixs: Ix[]) => planTransaction(ixs, { relayer, player, isGame: () => true });
  const refusedFor = (ixs: Ix[], code: string) => expect(() => planFor(ixs)).toThrowError(expect.objectContaining({ code }));
  const k = (pubkey = key(), isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });

  for (const program of GAMES) {
    for (const step of STEPS) {
      it(`${step} in ${program.toBase58().slice(0, 4)}: a game exit naming its Match, no Player signature`, () => {
        const match = key();
        const ix = gameStepIx(program, step, match, relayer);
        expect(planFor([ix])).toMatchObject({ kind: "game", class: "exit", names: [step], signers: [], playerSigns: false, obligations: [match], spend: { refundable: GAME_STEPS[step].rent } });
      });
    }
  }
  it("a finalize's rent includes the TXP records and shards a public settle creates for the winner", () => {
    expect(GAME_STEPS.finalize.rent).toBe(RECEIPT_RENT + PUBLIC_SETTLE_RENT);
    expect(GAME_STEPS.refund_untabled.rent).toBe(RECEIPT_RENT);
  });
  it("refuses every account that is not the one derived from the Game and the Match, in every position", () => {
    for (const step of STEPS) {
      const ix = gameStepIx(BURST, step, key(), relayer);
      const slots = stepSlots(BURST, step, matchIndexOf(BURST, step), ix.keys.map((x) => x.pubkey), relayer)!;
      slots.forEach(({ expect: want }, i) => {
        if (i > 0 && want) refusedFor([swap(ix, i, { pubkey: key() })], "bad-accounts");
      });
    }
  });
  it("derives the Config, the receipt and the Game record from the v2 seeds", () => {
    const match = key();
    const ix = gameStepIx(BURST, "finalize", match, relayer);
    const slots = stepSlots(BURST, "finalize", matchIndexOf(BURST, "finalize"), ix.keys.map((x) => x.pubkey), relayer)!;
    const byName = new Map(slots.map((s) => [s.slot.name, s.expect]));
    expect(byName.get("config")).toEqual(PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("config")], CORE_ID)[0]);
    expect(byName.get("receipt")).toEqual(PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("settled"), match.toBuffer()], CORE_ID)[0]);
    expect(byName.get("game_record")).toEqual(PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("game"), BURST.toBuffer()], CORE_ID)[0]);
  });
  it("a finalize names the operator that paid for the Assignment, writable, and leaves which key it is to the program (ticket 11)", () => {
    for (const program of GAMES) {
      const ix = gameStepIx(program, "finalize", key(), relayer);
      const slots = stepSlots(program, "finalize", matchIndexOf(program, "finalize"), ix.keys.map((x) => x.pubkey), relayer)!;
      const payer = slots.find((x) => x.slot.name === "payer");
      expect(payer).toMatchObject({ slot: { writable: true, signer: false }, expect: null });
      expect(slots.find((x) => x.slot.name === "assignment")?.slot.writable).toBe(true);
      expect(planFor([ix]).spend.refundable).toBe(GAME_STEPS.finalize.rent);
    }
  });
  it("pins the signer and writable flag of every account", () => {
    for (const step of STEPS) {
      const ix = gameStepIx(BURST, step, key(), relayer);
      ix.keys.forEach((x, i) => {
        refusedFor([swap(ix, i, { isWritable: !x.isWritable })], "bad-flags");
        refusedFor([swap(ix, i, { isSigner: !x.isSigner })], "bad-flags");
      });
    }
  });
  it("accepts remaining accounts, never a signer or the relayer, and no more than a close carries", () => {
    const match = key();
    const extras = Array.from({ length: MAX_CLOSING_EXTRA }, (_, i) => ({ pubkey: key(), isWritable: i % 2 === 0 }));
    const p = planFor([gameStepIx(BURST, "finalize", match, relayer, extras)]);
    expect(p.closes).toMatchObject({ match });
    expect(p.closes?.extras.map((e) => [e.pubkey.toBase58(), e.isWritable])).toEqual(extras.map((e) => [e.pubkey.toBase58(), e.isWritable]));
    refusedFor([gameStepIx(BURST, "finalize", match, relayer, [...extras, { pubkey: key(), isWritable: false }])], "bad-accounts");
    const fin = gameStepIx(BURST, "refund_untabled", match, relayer, [{ pubkey: key(), isWritable: true }]);
    refusedFor([swap(fin, fin.keys.length - 1, { isSigner: true })], "bad-accounts");
    refusedFor([swap(fin, fin.keys.length - 1, { pubkey: relayer })], "bad-accounts");
  });
  it("refuses the relayer anywhere but the caller, a missing account, a Game it has no layout for, and other data", () => {
    const close = gameStepIx(BURST, "close_assignment", key(), relayer);
    refusedFor([swap(close, 2, { pubkey: relayer })], "relayer-in-accounts");
    const fin = gameStepIx(BURST, "finalize", key(), relayer);
    refusedFor([swap(fin, 2, { pubkey: relayer })], "relayer-in-accounts");
    refusedFor([{ ...fin, keys: fin.keys.slice(0, -1) }], "bad-shape");
    refusedFor([{ ...fin, keys: [k(key(), true, true), ...fin.keys.slice(1)] }], "bad-signer");
    refusedFor([{ ...fin, programId: key() }], "bad-shape");
    refusedFor([{ ...fin, data: new Uint8Array([...GAME_STEPS.finalize.disc.subarray(0, 7), 0]) }], "relayer-in-accounts");
    refusedFor([fin, fin], "relayer-in-accounts");
  });

  describe("with the Tournaments a public settle opens first", () => {
    const fin = (extras: { pubkey: PublicKey; isWritable: boolean }[] = []) => gameStepIx(BURST, "finalize", key(), relayer, extras);
    it("up to three open_tournament, then the finalize: one exit whose rent is sunk", () => {
      for (let n = 1; n <= 3; n++) {
        const opens = Array.from({ length: n }, (_, i) => openTournament(BigInt(8 + i), relayer));
        const p = planFor([...opens, fin()]);
        expect(p).toMatchObject({ kind: "game", class: "exit", names: [...Array(n).fill("open_tournament"), "finalize"], opens: Array.from({ length: n }, (_, i) => BigInt(8 + i)) });
        expect(p.spend.sunk).toBeGreaterThan(0n);
      }
    });
    it("not four, not out of order, and not in front of anything but a finalize", () => {
      const opens = (n: number) => Array.from({ length: n }, (_, i) => openTournament(BigInt(8 + i), relayer));
      refusedFor([...opens(4), fin()], "bad-shape");
      refusedFor([openTournament(9n, relayer), openTournament(8n, relayer), fin()], "bad-args");
      refusedFor([openTournament(8n, relayer), gameStepIx(BURST, "refund_untabled", key(), relayer)], "bad-shape");
      refusedFor([openTournament(8n, relayer), gameStepIx(BURST, "close_assignment", key(), relayer)], "bad-shape");
    });
    it("not behind a finalize, and not in front of a Game's own move", () => {
      refusedFor([fin(), openTournament(8n, relayer)], "bad-shape");
      refusedFor([openTournament(8n, relayer), { programId: BURST, keys: [k(player, true, true)], data: new Uint8Array([1, 2, 3]) }], "bad-shape");
    });
    it("every open_tournament is checked as it is on its own (payer, previous, pool)", () => {
      const bad = swap(openTournament(8n, relayer), at("open_tournament", "pool"), { pubkey: key() });
      refusedFor([bad, fin()], "bad-account");
    });
  });
});

describe("a Game's own transaction (a Player's move on the base layer)", () => {
  it("a Game instruction without the relayer, signed by the Player, for a listed Game", () => {
    const p = plan([{ programId: game, keys: [{ pubkey: player, isSigner: true, isWritable: true }, { pubkey: key(), isSigner: false, isWritable: true }], data: new Uint8Array([1, 2, 3]) }]);
    expect(p).toMatchObject({ kind: "game", class: "continue" });
  });
  it("a Game instruction naming the relayer, or signed by someone else", () => {
    const base = { programId: game, data: new Uint8Array([1]) };
    refused([{ ...base, keys: [{ pubkey: relayer, isSigner: false, isWritable: false }] }], "relayer-in-accounts");
    refused([{ ...base, keys: [{ pubkey: key(), isSigner: true, isWritable: false }] }], "bad-signer");
  });
  it("does not travel with Core's instructions", () => {
    refused([openMatchIx(relayer, player, game), { programId: game, keys: [], data: new Uint8Array([1]) }], "bad-shape");
  });
});

describe("refused", () => {
  it("unknown programs: System transfer, compute budget, an unlisted Game", () => {
    refused([SystemProgram.transfer({ fromPubkey: relayer, toPubkey: player, lamports: 1 })], "unknown-program");
    refused([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 })], "unknown-program");
    refused([{ programId: key(), keys: [], data: new Uint8Array([1]) }], "unknown-program");
  });
  it("Core instructions that are not in the table, and unknown discriminators", () => {
    const named = (name: string): Ix => ({ programId: CORE_ID, keys: [], data: Buffer.from((coreIdl as unknown as { instructions: { name: string; discriminator: number[] }[] }).instructions.find((i) => i.name === name)!.discriminator) });
    for (const n of ["set_sponsor", "settle_match", "sweep_surplus", "set_break", "set_self_exclusion", "set_entry_limit", "set_name_wallet", "close_receipt", "close_pair", "extend_match_deadline"]) {
      refused([named(n)], "unknown-instruction");
    }
    refused([{ programId: CORE_ID, keys: [], data: new Uint8Array(8) }], "unknown-instruction");
  });
  it("the instructions the old economy had are not instructions of the core any more", () => {
    const names = (coreIdl as unknown as { instructions: { name: string }[] }).instructions.map((i) => i.name);
    for (const gone of ["open_ticket", "stage_entry", "match_chunk", "redeem", "unlock", "create_offer", "grow_store_sponsored", "request_instant_redeem"]) expect(names).not.toContain(gone);
  });
  it("empty and oversized transactions", () => {
    refused([], "bad-shape");
    const open = openMatchIx(relayer, player, game);
    refused(Array(5).fill(open), "bad-shape");
  });
  it("a Match's own account at the wrong address", () => {
    const ix = openMatchIx(relayer, player, game, { n: 3n });
    expect(ix.keys[at("open_match", "match_state")].pubkey).toEqual(matchPda(accountPda(player), 3n));
    refused([swap(ix, at("open_match", "match_state"), { pubkey: matchPda(accountPda(player), 4n) })], "bad-account");
  });
});
