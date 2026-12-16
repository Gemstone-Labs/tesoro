import { afterEach, describe, expect, it, vi } from "vitest";
import { QUICK_PLAY_DEFAULT, type QuickPlaySetting } from "./quick-play-setting";
import { createQuickPlayStore, quickPlayRemote, type QuickPlayRemote } from "./quick-play-store";

const ANA = "AnaWallet";
const settled = () => new Promise((r) => setTimeout(r, 0));

/** A server that answers each `get` from the queue; `set` echoes what was saved. */
function server(...answers: (QuickPlaySetting | null | Error)[]) {
  const saved: QuickPlaySetting[] = [];
  const remote: QuickPlayRemote = {
    get: vi.fn(async () => {
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return a ?? null;
    }),
    set: vi.fn(async (_address: string, s: QuickPlaySetting) => {
      saved.push(s);
      return s;
    }),
  };
  return { remote, saved };
}

describe("Quick play store", () => {
  it("reads once per wallet and shows what the Player saved", async () => {
    const store = createQuickPlayStore();
    const { remote } = server({ games: ["holdem"] });
    expect(store.read(ANA)).toEqual({ status: "loading" });
    store.load(ANA, remote);
    store.load(ANA, remote);
    await settled();
    expect(store.read(ANA)).toEqual({ status: "ready", setting: { games: ["holdem"] } });
    expect(remote.get).toHaveBeenCalledTimes(1);
  });

  it("uses every Game only when the read succeeded and found nothing saved", async () => {
    const store = createQuickPlayStore();
    store.load(ANA, server(null).remote);
    await settled();
    expect(store.read(ANA)).toEqual({ status: "ready", setting: QUICK_PLAY_DEFAULT });
  });

  it("keeps a read refused before the sign-in token was ready as failed, never the default, and reads again on retry", async () => {
    const store = createQuickPlayStore();
    const { remote } = server(new Error("This wallet is not yours."), { games: ["holdem"] });
    store.load(ANA, remote);
    await settled();
    expect(store.read(ANA)).toMatchObject({ status: "failed" });
    store.load(ANA, remote);
    await settled();
    expect(store.read(ANA)).toMatchObject({ status: "failed" });
    store.retry(ANA, remote);
    expect(store.read(ANA)).toEqual({ status: "loading" });
    await settled();
    expect(store.read(ANA)).toEqual({ status: "ready", setting: { games: ["holdem"] } });
  });

  it("refuses to save over a setting it could not read", async () => {
    const store = createQuickPlayStore();
    const { remote, saved } = server(new Error("That didn’t go through. Try again in a moment."));
    store.load(ANA, remote);
    await settled();
    await expect(store.save(ANA, { games: ["vanguard"] }, remote)).rejects.toThrow();
    expect(saved).toEqual([]);
  });

  it("shows a save straight away", async () => {
    const store = createQuickPlayStore();
    const { remote, saved } = server(null);
    store.load(ANA, remote);
    await settled();
    const seen = vi.fn();
    store.subscribe(seen);
    await store.save(ANA, { games: ["vanguard"] }, remote);
    expect(saved).toEqual([{ games: ["vanguard"] }]);
    expect(store.read(ANA)).toEqual({ status: "ready", setting: { games: ["vanguard"] } });
    expect(seen).toHaveBeenCalled();
  });
});

describe("Quick play remote", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (status: number, body: unknown) => vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status }));
  const auth = { getAccessToken: async () => "access", getIdentityToken: async () => "identity" };

  it("sends the sign-in's tokens from the auth state it was given", async () => {
    const fetch = reply(200, { setting: { games: ["holdem"] } });
    vi.stubGlobal("fetch", fetch);
    expect(await quickPlayRemote(auth).get(ANA)).toEqual({ games: ["holdem"] });
    const headers = fetch.mock.calls[0][1].headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer access");
    expect(headers["privy-id-token"]).toBe("identity");
  });

  it.each([403, 500])("throws on a %i so the read is never taken for no setting", async (status) => {
    vi.stubGlobal("fetch", reply(status, { error: "Nope." }));
    await expect(quickPlayRemote(auth).get(ANA)).rejects.toThrow("Nope.");
  });
});
