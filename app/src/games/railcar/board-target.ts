import { DEV_WALLET } from "@/lib/chain/config";

/**
 * The car a bot rehearsal pins its Board to, from `?boardTarget=` (app/scripts/paid-play.mjs). Dev builds only
 * (NEXT_PUBLIC_DEV_WALLET=1): real builds ignore the parameter, so a shared link can never refuse a Player's Board.
 */
export function boardTarget(search: string): string | null {
  if (!DEV_WALLET) return null;
  return new URLSearchParams(search).get("boardTarget");
}
