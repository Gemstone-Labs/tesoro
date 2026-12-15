import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { accountPda } from "../../lib/chain/core/pdas";
import { newNonce } from "../../lib/chain/signed-request";
import { DemoHttpError, type AuthEnv } from "../request-auth";
import { handleQuickPlay } from "./routes";
import { MemoryQuickPlayStore } from "./store";

const NOW = 1_800_000_000_000;
const APP = "app";
/** Privy configured: the access token names user `u-<wallet>`, whose identity token lists that wallet. */
const privy: AuthEnv = {
  privyAppId: APP,
  production: true,
  devWallet: false,
  verifyToken: async (t) => (t.startsWith("u-") ? t : null),
  verifyIdentity: async (t) => ({ sub: `u-${t}`, wallets: [t] }),
};

const auth = (kp: Keypair, step: string) => ({ step, address: kp.publicKey.toBase58(), ts: NOW, nonce: newNonce() });
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof DemoHttpError ? e.code : String(e);
  }
};

describe("Quick play setting route", () => {
  const setup = () => {
    const store = new MemoryQuickPlayStore();
    const as = (kp: Keypair) => {
      const w = kp.publicKey.toBase58();
      return (body: Record<string, unknown>) => handleQuickPlay({ store }, body, `Bearer u-${w}`, w, privy, NOW);
    };
    return { store, as };
  };

  it("reads nothing before the Player saves, then what they saved, keyed by their Account", async () => {
    const { store, as } = setup();
    const kp = Keypair.generate();
    expect(await as(kp)({ auth: auth(kp, "get") })).toEqual({ setting: null });
    expect(await as(kp)({ auth: auth(kp, "set"), games: ["block-puzzle", "holdem"], entry: 5 })).toEqual({ setting: { games: ["holdem", "block-puzzle"], entry: 5 } });
    expect(await as(kp)({ auth: auth(kp, "get") })).toEqual({ setting: { games: ["holdem", "block-puzzle"], entry: 5 } });
    expect([...store.rows.keys()]).toEqual([accountPda(kp.publicKey).toBase58()]);
  });

  it("keeps Accounts apart", async () => {
    const { as } = setup();
    const a = Keypair.generate();
    const b = Keypair.generate();
    await as(a)({ auth: auth(a, "set"), games: ["holdem"], entry: 10 });
    expect(await as(b)({ auth: auth(b, "get") })).toEqual({ setting: null });
  });

  it("refuses a setting with no Game, a Game that is not head-to-head or an entry off the ladder", async () => {
    const { store, as } = setup();
    const kp = Keypair.generate();
    expect(await code(as(kp)({ auth: auth(kp, "set"), games: [], entry: 1 }))).toBe("bad-setting");
    expect(await code(as(kp)({ auth: auth(kp, "set"), games: ["railcar"], entry: 1 }))).toBe("bad-setting");
    expect(await code(as(kp)({ auth: auth(kp, "set"), games: ["holdem"], entry: 2 }))).toBe("bad-setting");
    expect(store.rows.size).toBe(0);
  });

  it("refuses a signed-out request and one that speaks for a wallet that is not the Player's", async () => {
    const { store } = setup();
    const kp = Keypair.generate();
    const other = Keypair.generate();
    const w = kp.publicKey.toBase58();
    const body = { auth: auth(kp, "set"), games: ["holdem"], entry: 1 };
    expect(await code(handleQuickPlay({ store }, body, null, w, privy, NOW))).toBe("signed-out");
    expect(await code(handleQuickPlay({ store }, { ...body, auth: auth(other, "set") }, `Bearer u-${w}`, w, privy, NOW))).toBe("wallet-not-yours");
    expect(await code(handleQuickPlay({ store }, { ...body, auth: auth(kp, "delete") }, `Bearer u-${w}`, w, privy, NOW))).toBe("bad-request");
    expect(store.rows.size).toBe(0);
  });
});
