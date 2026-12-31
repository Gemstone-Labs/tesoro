import { Keypair, PublicKey } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const relayer = Keypair.generate().publicKey;
const m = vi.hoisted(() => ({ paused: false, sponsoredSend: vi.fn(async () => "sponsored"), sendBase: vi.fn(async () => "own"), ensureSol: vi.fn(async () => undefined) }));

vi.mock("./client", () => ({ getChain: () => ({ sendBase: m.sendBase }) }));
vi.mock("./demo-client", () => ({ ensureSol: m.ensureSol }));
vi.mock("./sponsor-client", async (orig) => ({
  ...(await orig<typeof import("./sponsor-client")>()),
  sponsorStatus: async () => ({ relayer: relayer.toBase58(), paused: m.paused, low: false }),
  sponsoredSend: m.sponsoredSend,
}));

import { sendSponsoredOrOwn } from "./sponsored-or-own";
import { SponsorError } from "./sponsor-client";
import { isUnsettled } from "./last-sent";
import { TxExpiredError } from "@/games/block-puzzle/tx";
import { RETRY } from "../errors";

const signer = { publicKey: Keypair.generate().publicKey, signSerialized: async (b: Uint8Array) => b } as never;
const seen: { payer: PublicKey; sponsored: boolean }[] = [];
const build = async (payer: PublicKey, sponsored: boolean) => {
  seen.push({ payer, sponsored });
  return [];
};

describe("sendSponsoredOrOwn", () => {
  beforeEach(() => {
    m.paused = false;
    seen.length = 0;
    vi.clearAllMocks();
    m.sponsoredSend.mockImplementation(async () => "sponsored");
  });

  it("builds the step for the relayer and lets it pay", async () => {
    expect(await sendSponsoredOrOwn(signer, async () => null, build)).toBe("sponsored");
    expect(seen).toEqual([{ payer: relayer, sponsored: true }]);
    expect(m.ensureSol).not.toHaveBeenCalled();
  });

  it("asks the server for an exit while it is paused, and pays itself only when that is refused", async () => {
    m.paused = true;
    expect(await sendSponsoredOrOwn(signer, async () => null, build, { exit: true })).toBe("sponsored");
    expect(seen).toEqual([{ payer: relayer, sponsored: true }]);
    m.sponsoredSend.mockRejectedValueOnce(new SponsorError("empty", "sponsor-empty", 503));
    expect(await sendSponsoredOrOwn(signer, async () => null, build, { exit: true })).toBe("own");
  });

  it("an exit whose copy may be on chain is not paid for a second time, paused or not", async () => {
    m.paused = true;
    m.sponsoredSend.mockRejectedValueOnce(new Error("We could not confirm it yet."));
    await expect(sendSponsoredOrOwn(signer, async () => null, build, { exit: true })).rejects.toThrow("could not confirm");
    expect(m.sendBase).not.toHaveBeenCalled();
  });

  it("an exit whose build ran out while the Player approved it is asked for once more; an entry is not", async () => {
    const expired = new SponsorError("That transaction expired. Try again.", "expired", 400, true);
    m.sponsoredSend.mockRejectedValueOnce(expired);
    expect(await sendSponsoredOrOwn(signer, async () => null, build, { exit: true })).toBe("sponsored");
    expect(m.sponsoredSend).toHaveBeenCalledTimes(2);
    expect(m.ensureSol).not.toHaveBeenCalled();
    m.sponsoredSend.mockClear().mockRejectedValue(expired);
    expect(await sendSponsoredOrOwn(signer, async () => null, build, { exit: true })).toBe("own");
    expect(m.sponsoredSend).toHaveBeenCalledTimes(2);
    m.sponsoredSend.mockClear();
    expect(await sendSponsoredOrOwn(signer, async () => null, build)).toBe("own");
    expect(m.sponsoredSend).toHaveBeenCalledTimes(1);
  });

  it("a cash-out whose build ran out leaves nothing to wait for when asking again fails", async () => {
    const sent = { tx: "t", meta: "m", mac: "c" };
    const send = m.sponsoredSend as unknown as { mockImplementationOnce(f: (...a: [unknown, unknown, unknown, { beforeSend(tx: unknown): Promise<void> }]) => Promise<string>): typeof send };
    send
      .mockImplementationOnce(async (_s, _t, _i, o) => (await o.beforeSend(sent), Promise.reject(new SponsorError("expired", "expired", 400, true))))
      .mockImplementationOnce(async () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(sendSponsoredOrOwn(signer, async () => null, build, { exit: true, paid: { move: "cash-out", amount: 1n } })).rejects.toThrow("Failed to fetch");
    expect(isUnsettled("cash-out", (signer as { publicKey: PublicKey }).publicKey.toBase58())).toBe(false);
  });

  it("an exit nobody can pay for says why the relayer did not, or to try again, never what the top-up says", async () => {
    const topUp = new Error("On mainnet you pay your own gas and the cross-chain fee.");
    const said = async (refusal: unknown, opts = {}) => {
      m.sponsoredSend.mockRejectedValue(refusal);
      m.ensureSol.mockRejectedValueOnce(topUp);
      return sendSponsoredOrOwn(signer, async () => null, build, { exit: true, ...opts }).then(() => "sent", (e: Error) => e.message);
    };
    expect(await said(new SponsorError("Pay from your own SOL.", "sponsor-empty", 503))).toBe("Pay from your own SOL.");
    expect(await said(new TxExpiredError())).toBe(RETRY);
    expect(await said(null, { walletPays: true })).toBe(RETRY);
    expect(m.sendBase).not.toHaveBeenCalled();
  });

  it("pays its own rent when the relayer is paused, refuses, or the wallet cannot take part", async () => {
    m.paused = true;
    expect(await sendSponsoredOrOwn(signer, async () => null, build)).toBe("own");
    expect(seen.at(-1)).toEqual({ payer: (signer as { publicKey: PublicKey }).publicKey, sponsored: false });
    expect(m.ensureSol).toHaveBeenCalledTimes(1);
    m.paused = false;
    m.sponsoredSend.mockRejectedValueOnce(new SponsorError("limit", "account-limit", 429));
    expect(await sendSponsoredOrOwn(signer, async () => null, build)).toBe("own");
    expect(await sendSponsoredOrOwn({ publicKey: Keypair.generate().publicKey } as never, async () => null, build)).toBe("own");
  });
});
