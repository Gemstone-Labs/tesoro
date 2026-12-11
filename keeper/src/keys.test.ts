import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { keypairFromEnv } from "./keys.ts";

describe("keypairFromEnv", () => {
  it("parses the keypair file's JSON array", () => {
    const kp = Keypair.generate();
    const got = keypairFromEnv("K", { K: ` ${JSON.stringify(Array.from(kp.secretKey))}\n` });
    assert.ok(got?.publicKey.equals(kp.publicKey));
  });

  it("is undefined when unset or empty, so the caller falls back to its file", () => {
    assert.equal(keypairFromEnv("K", {}), undefined);
    assert.equal(keypairFromEnv("K", { K: "  " }), undefined);
  });

  it("rejects a malformed value without quoting it", () => {
    assert.throws(() => keypairFromEnv("K", { K: "[1,2,SECRETISH]" }), (e: Error) => /^K is not a Solana keypair/.test(e.message) && !e.message.includes("SECRETISH"));
  });
});
