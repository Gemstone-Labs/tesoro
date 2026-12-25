import { expect, it, vi } from "vitest";
import { sponsorPda } from "@/lib/chain/core/pdas";
import { ensureSol } from "@/lib/chain/demo-client";
import { sponsoredSend, sponsorStatus } from "@/lib/chain/sponsor-client";
import { saveProfile, setProfileIx } from "@/lib/identity/chain";
import { key } from "./fixtures";
import { planTransaction } from "./rules";

vi.mock("@/lib/chain/read", () => ({ accountExists: async () => true }));
vi.mock("@/lib/chain/demo-client", () => ({ ensureSol: vi.fn() }));
vi.mock("@/lib/chain/sponsor-client", async (orig) => ({ ...(await orig<typeof import("@/lib/chain/sponsor-client")>()), sponsorStatus: vi.fn(), sponsoredSend: vi.fn() }));

const player = key();
const relayer = key();
const ctx = { player, relayer, isGame: () => false };

it("saveProfile sends a lone sponsored set_profile with the rent core charges against profiles_cap", async () => {
  vi.mocked(sponsorStatus).mockResolvedValue({ relayer: relayer.toBase58(), paused: false, low: false });
  vi.mocked(sponsoredSend).mockResolvedValue("sponsored");
  const signer = { publicKey: player, signTransaction: vi.fn(), signMessage: vi.fn(), signSerialized: vi.fn() };
  expect(await saveProfile(signer, async () => null, "Ana", { kind: "default" })).toBe("sponsored");
  expect(ensureSol).not.toHaveBeenCalled();
  expect(sponsoredSend).toHaveBeenCalledTimes(1);
  const ixs = vi.mocked(sponsoredSend).mock.calls[0][2];
  expect(ixs[0].keys).toContainEqual({ pubkey: relayer, isSigner: true, isWritable: true });
  expect(ixs[0].keys).toContainEqual({ pubkey: sponsorPda(), isSigner: false, isWritable: true });
  expect(planTransaction(ixs, ctx)).toMatchObject({
    names: ["set_profile"], class: "continue", playerSigns: true, signers: [player], onboarding: false,
    cu: 200_000, spend: { refundable: 0n, sunk: (96n + 128n) * 6_960n },
  });
});

it("refuses to front Profile rent without the sponsor", async () => {
  const ix = await setProfileIx(player, "Ana", { kind: "default" }, { payer: relayer });
  expect(() => planTransaction([ix], ctx)).toThrowError(expect.objectContaining({ code: "bad-accounts" }));
});
