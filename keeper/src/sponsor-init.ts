import anchor, { type Idl } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram, type AccountInfo, type TransactionInstruction } from "@solana/web3.js";
import { coreIx } from "../../app/src/lib/chain/core-ix.ts";
import { CORE_ID, configPda, sponsorPda } from "../../app/src/lib/chain/core/pdas.ts";
import idl from "../../app/src/lib/chain/idl/tesoro_core.json" with { type: "json" };

type Info = AccountInfo<Buffer> | null;
type Settings = { relayer: PublicKey; accounts_cap: bigint; profiles_cap: bigint };
const coder = new anchor.BorshAccountsCoder(idl as unknown as Idl);

export function checkSponsor(info: Info, settings?: Settings) {
  if (!info?.owner.equals(CORE_ID)) throw new Error("Missing or foreign SponsorState");
  const state = coder.decode("SponsorState", info.data);
  const [, bump] = PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("sponsor")], CORE_ID);
  if (state.bump !== bump) throw new Error("Wrong SponsorState bump");
  if (settings) {
    const expected = { ...settings, accounts_spent: 0n, profiles_spent: 0n, paused: false };
    for (const [key, value] of Object.entries(expected)) {
      if (String(state[key]) !== String(value)) throw new Error(`Wrong SponsorState ${key}`);
    }
  }
  return state;
}

export function sponsorInstructions(admin: PublicKey, info: Info, settings?: Settings, fund?: bigint) {
  const sponsor = sponsorPda();
  const ixs: TransactionInstruction[] = [];
  if (settings) {
    if (info) throw new Error("SponsorState already exists");
    if (settings.relayer.equals(PublicKey.default) || !PublicKey.isOnCurve(settings.relayer.toBytes())) throw new Error("Expected a relayer signer");
    ixs.push(coreIx("init_sponsor", { admin, config: configPda(), sponsor }, settings));
  } else {
    if (!fund) throw new Error("Specify sponsor settings or --fund");
    checkSponsor(info);
  }
  if (fund) ixs.push(SystemProgram.transfer({ fromPubkey: admin, toPubkey: sponsor, lamports: fund }));
  return ixs;
}
