import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import { CORE_ID, eventAuthority, gameRecordOf, matchAddress, matchRefOf, pairAddress, receiptAddress } from "./kit.ts";
import { loadIdl } from "./runtime.ts";

const k = () => Keypair.generate().publicKey;

describe("addresses", () => {
  it("a Match lives at ['v2', 'match', opener, n]", () => {
    const opener = k();
    const ref = matchRefOf({ opener: opener.toBytes(), n: { toString: () => "5" } });
    const n = Buffer.alloc(8);
    n.writeBigUInt64LE(5n);
    assert.equal(matchAddress(ref).toBase58(), PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("match"), opener.toBuffer(), n], CORE_ID)[0].toBase58());
  });
});

describe("addresses agree with the IDL's seeds", () => {
  const idl = loadIdl("tesoro_core");
  const seedsOf = (instruction: string, account: string) => {
    const hit = idl.instructions.find((i: any) => i.name === instruction).accounts.find((a: any) => a.name === account);
    return hit.pda.seeds as { kind: string; value?: number[]; path?: string }[];
  };
  const addr = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, CORE_ID)[0];
  const named = (seeds: { kind: string; value?: number[]; path?: string }[]) => seeds.map((x) => x.path ?? Buffer.from(x.value!).toString());

  it("the event authority has no 'v2' prefix: Anchor fixes it", () => {
    assert.equal(addr(seedsOf("refund_match", "event_authority").map((s) => Buffer.from(s.value!))).toBase58(), eventAuthority.toBase58());
  });

  it("the Match, its receipt, a Game's record and a pair, each led by 'v2'", () => {
    const [opener, joiner, game] = [k(), k(), k()];
    const match = matchAddress({ opener, n: 3n });
    assert.deepEqual(named(seedsOf("refund_match", "match_state")), ["v2", "match", "match_state.inner.id.opener", "match_state.inner.id.n"]);
    assert.deepEqual(named(seedsOf("refund_match", "receipt")), ["v2", "settled", "match_state"]);
    assert.deepEqual(named(seedsOf("refund_match", "game_record")), ["v2", "game", "match_state.inner.game"]);
    assert.deepEqual(named(seedsOf("close_pair", "pair")), ["v2", "pair", "pair.opener", "pair.joiner"]);
    const v2 = Buffer.from("v2");
    assert.equal(receiptAddress(match).toBase58(), addr([v2, Buffer.from("settled"), match.toBuffer()]).toBase58());
    assert.equal(gameRecordOf(game).toBase58(), addr([v2, Buffer.from("game"), game.toBuffer()]).toBase58());
    assert.equal(pairAddress(opener, joiner).toBase58(), addr([v2, Buffer.from("pair"), opener.toBuffer(), joiner.toBuffer()]).toBase58());
  });
});
