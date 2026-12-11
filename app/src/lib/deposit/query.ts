import { GAME_NAMES, type GameId } from "@/lib/mock";
import type { DepositIntent } from "./bus";

/**
 * `/wallet?deposit=1` (and `?open=1`, from old links and `/vault`) means "open Buy Gemas". A game that sent the Player adds
 * `game` and the entry as `need`.
 */
export function readGemasQuery(params: URLSearchParams): { wanted: boolean; intent: DepositIntent | null } {
  const wanted = params.get("deposit") === "1" || params.get("open") === "1";
  const game = params.get("game");
  const need = Math.floor(Number(params.get("need")));
  const intent: DepositIntent | null = game && game in GAME_NAMES ? { game: game as GameId, need: need > 0 ? need : null } : null;
  return { wanted, intent };
}
