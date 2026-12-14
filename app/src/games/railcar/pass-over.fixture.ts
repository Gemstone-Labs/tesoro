import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, PublicKey, type AccountInfo } from "@solana/web3.js";
import { CORE_ID } from "../../lib/chain/core/pdas";
import core from "../../lib/chain/idl/tesoro_core.json";
import railcar from "../../lib/chain/idl/railcar.json";
import { RAILCAR_PROGRAM_ID, carPda, configPda, tablePda } from "./chain";

/** The pass-over closed Car 21 and advanced Table 1, leaving Config and the pre-v2 Match behind. */
export async function passedOver21() {
  const opener = Keypair.generate().publicKey;
  const [match] = PublicKey.findProgramAddressSync([Buffer.from("match"), opener.toBuffer(), Buffer.alloc(8)], CORE_ID);
  const data = Buffer.alloc(1127);
  Buffer.from(core.accounts.find(a => a.name === "ManySeatMatch")!.discriminator).copy(data);
  const coder = new BorshAccountsCoder(railcar as unknown as Idl);
  const config = await coder.encode("RailcarConfig", {
    bump: PublicKey.findProgramAddressSync([Buffer.from("config")], RAILCAR_PROGRAM_ID)[1],
    operator: opener, tables: 2, next_car: new BN(22), boarding_match: match,
  });
  const rows = new Map<string, AccountInfo<Buffer>>();
  const put = (key: PublicKey, data: Buffer, owner = RAILCAR_PROGRAM_ID) =>
    rows.set(String(key), { owner, data, lamports: 10_000_000, executable: false });
  put(configPda(), config);
  put(match, data, CORE_ID);
  for (const index of [0, 1]) {
    const table = Buffer.alloc(8 + 308 + 100 * 88);
    table.writeUInt16LE(index, 8 + 2);
    new DataView(table.buffer, table.byteOffset, table.byteLength).setBigUint64(8 + 32, BigInt(22 + index), true);
    put(tablePda(index), table);
  }
  const many = async (keys: PublicKey[]) => keys.map(k => rows.get(String(k)) ?? null);
  async function restoreCar() {
    put(carPda(21),
      await coder.encode("Car", { bump: 1, car_no: new BN(21), tesoro_match: match, table: 1, tables: 2, opened_at: new BN(1), payer: opener, revealed: false }));
  }
  return { match, opener, rows, many, restoreCar };
}
