import { Keypair } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mayPayYourself } from "./entry";
import { SponsorError } from "./sponsor-client";

const { sendBase, sponsoredSend, status } = vi.hoisted(() => ({ sendBase: vi.fn(), sponsoredSend: vi.fn(), status: { closed: false } }));

vi.mock("./client", () => ({ getChain: () => ({ base: {}, sendBase }) }));
vi.mock("./sponsor-client", async (orig) => ({ ...(await orig<typeof import("./sponsor-client")>()), sponsorStatus: async () => ({ relayer: Keypair.generate().publicKey.toBase58(), paused: false, low: false, closed: status.closed }), entriesStatus: async () => ({ closed: status.closed }), sponsoredSend, sponsoredSendBuilt: async (...a: unknown[]) => ({ sig: await (sponsoredSend as (...x: unknown[]) => Promise<string>)(...a), table: false }) }));
vi.mock("./demo-client", () => ({ ensureSol: async () => undefined }));
vi.mock("./age-client", async (orig) => ({ ...(await orig<typeof import("./age-client")>()), requireStoredAge: async () => undefined }));

const k = () => Keypair.generate().publicKey;

describe("when the Player pays instead", () => {
  it("falls back for a paused or limited relayer, not for a refusal that is the Player's own", () => {
    expect(mayPayYourself(new SponsorError("x", "sponsor-paused", 503))).toBe(true);
    expect(mayPayYourself(new SponsorError("x", "account-limit", 429))).toBe(true);
    expect(mayPayYourself(new SponsorError("x", "no-gemas", 403))).toBe(false);
    expect(mayPayYourself(new Error("boom"))).toBe(false);
  });
});


describe("sendEntryTx", () => {
  beforeEach(() => {
    sendBase.mockReset();
    sponsoredSend.mockReset();
  });
  const signer = { publicKey: Keypair.generate().publicKey, signSerialized: async (b: Uint8Array) => b, signTransaction: async (t: unknown) => t, signMessage: async (m: Uint8Array) => m } as never;

  it("uses the relayer when it can pay, building with the relayer as payer", async () => {
    const { sendEntryTx } = await import("./entry");
    sponsoredSend.mockResolvedValue("sig1");
    const seen: boolean[] = [];
    const r = await sendEntryTx(signer, async () => null, async (_p, sponsored) => (seen.push(sponsored), []));
    expect(r).toEqual({ sig: "sig1", sponsored: true, table: false });
    expect(seen).toEqual([true]);
    expect(sendBase).not.toHaveBeenCalled();
  });

  it("pays itself when the relayer is out of free transactions, and when asked not to use it", async () => {
    const { sendEntryTx } = await import("./entry");
    sponsoredSend.mockRejectedValue(new SponsorError("empty", "sponsor-empty", 503));
    sendBase.mockResolvedValue("sig2");
    const seen: boolean[] = [];
    expect(await sendEntryTx(signer, async () => null, async (_p, s) => (seen.push(s), []))).toEqual({ sig: "sig2", sponsored: false, table: false });
    expect(seen).toEqual([true, false]);
    sponsoredSend.mockClear();
    expect((await sendEntryTx(signer, async () => null, async () => [], { sponsorable: false })).sponsored).toBe(false);
    expect(sponsoredSend).not.toHaveBeenCalled();
  });

  it("sends nothing while entries are closed for a release: not sponsored, and not from the Player's own SOL", async () => {
    const { sendEntryTx, resetRelayerCacheForTest } = await import("./entry");
    resetRelayerCacheForTest();
    status.closed = true;
    const built: boolean[] = [];
    await expect(sendEntryTx(signer, async () => null, async (_p, s) => (built.push(s), []))).rejects.toThrow("being updated");
    await expect(sendEntryTx(signer, async () => null, async () => [], { sponsorable: false })).rejects.toThrow("being updated");
    expect([built, sponsoredSend.mock.calls.length, sendBase.mock.calls.length]).toEqual([[], 0, 0]);
    status.closed = false;
    resetRelayerCacheForTest();
  });

  it("hands the sponsor the hint beside the instructions", async () => {
    const { sendEntryTx } = await import("./entry");
    sponsoredSend.mockResolvedValue("sig1");
    const offer = k();
    await sendEntryTx(signer, async () => null, async () => [], { hint: { offer } });
    expect(sponsoredSend.mock.calls[0][3]).toMatchObject({ entry: true, hint: { offer } });
  });

  it("does not pay itself past a refusal that is not about the relayer", async () => {
    const { sendEntryTx } = await import("./entry");
    sponsoredSend.mockRejectedValue(new SponsorError("no gemas", "no-gemas", 403));
    await expect(sendEntryTx(signer, async () => null, async () => [])).rejects.toThrow(/no gemas/);
    expect(sendBase).not.toHaveBeenCalled();
  });
});
