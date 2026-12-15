import { parseQuickPlaySetting, type QuickPlaySetting } from "@/lib/quick-play-setting";
import { DemoHttpError, NonceStore, verifySignedRequest, type AuthEnv } from "../request-auth";
import type { QuickPlayStore } from "./store";

export interface QuickPlayDeps {
  store: QuickPlayStore;
  now?: () => number;
}

const nonces = new NonceStore();

/**
 * The signed-in Player's own Quick play setting: `get` reads it, `set` saves it. The sign-in alone authenticates both (the
 * identity token shows the wallet is the Player's), so neither asks the wallet to sign. Keyed by the Account, like the Profile.
 */
export async function handleQuickPlay(
  deps: QuickPlayDeps,
  raw: unknown,
  authorization: string | null,
  identityToken: string | null,
  env?: AuthEnv,
  now?: number,
): Promise<{ setting: QuickPlaySetting | null }> {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const steps = ["get", "set"] as const;
  const req = await verifySignedRequest("tesoro-quick-play", steps, body.auth, authorization, { nonces, env, now, tokenOnly: steps, identityToken });
  const account = req.account.toBase58();
  if (req.step === "get") return { setting: await deps.store.get(account) };
  const setting = parseQuickPlaySetting({ games: body.games, entry: body.entry });
  if (!setting) throw new DemoHttpError(400, "bad-setting", "Pick at least one Game and an entry.");
  await deps.store.put(account, setting, new Date((deps.now ?? Date.now)()).toISOString());
  return { setting };
}
