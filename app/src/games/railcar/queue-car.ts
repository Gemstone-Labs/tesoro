import { PublicKey } from "@solana/web3.js";
import { loadCar } from "../../lib/chain/many-seat-plan";
import type { Reader } from "../../lib/chain/tx-fit";
import { carPda, decodeCarAccount, type RailcarConfigView } from "./chain";

/** Config keeps the last Match even after a pass-over closes its Car. Keep that key for open_car. */
export async function loadQueueCar(read: Reader, config: RailcarConfigView) {
  if (config.nextCar === 0n || config.boardingMatch.equals(PublicKey.default)) return null;
  const carNo = config.nextCar - 1n;
  const [info] = await read.many([carPda(carNo)]);
  if (!info) return null;
  const { table, tesoroMatch } = decodeCarAccount(info.data);
  if (!tesoroMatch.equals(config.boardingMatch)) throw new Error("Railcar Car and Config disagree on the boarding Match");
  const loaded = await loadCar(read, tesoroMatch);
  return loaded && { carNo, table, loaded };
}
