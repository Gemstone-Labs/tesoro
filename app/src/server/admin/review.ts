import { DemoHttpError, NonceStore, verifySignedRequest, type AuthEnv } from "../request-auth";
import { reviewFlags, type ReviewReply, type ReviewTournament, type TournamentInput } from "@/lib/review/flags";
import { reviewUntil, type TournamentState } from "@/lib/chain/core/tournament-state";

export interface ReviewDeps {
  /** Wallets allowed in, base58 (parsed from ADMIN_WALLETS). */
  admins: string[];
  /** Public chain reads for these Tournaments. */
  windows: () => Promise<ReviewWindow[]>;
  load: (tournaments: number[]) => Promise<TournamentInput[]>;
}

const nonces = new NonceStore();
const STEPS = ["review"] as const;

/** `ADMIN_WALLETS`: comma separated base58 wallet addresses. Blank entries are ignored. */
export const parseAdmins = (raw: string | undefined): string[] => (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);

export type ReviewWindow = Pick<TournamentState, "n" | "stage" | "sealedAt" | "rules">;

/** Sealing may be late. A review window starts when the Tournament actually seals. */
export function reviewTournaments(now: number, windows: ReviewWindow[]): ReviewTournament[] {
  const active: ReviewTournament[] = [];
  for (const t of windows) {
    const number = Number(t.n);
    if (t.stage === "running") active.push({ number, phase: "current" });
    if (t.stage === "sealed" && now < reviewUntil(t)) active.push({ number, phase: "review", windowEnds: reviewUntil(t) });
  }
  return active;
}

/** Admin-only: a wallet-signed request from an address in ADMIN_WALLETS. Anyone else gets the same plain refusal. */
export async function handleReview(deps: ReviewDeps, body: unknown, authorization: string | null, env?: AuthEnv, now = Date.now()): Promise<ReviewReply> {
  if (!deps.admins.length) throw new DemoHttpError(503, "not-configured", "The review page is not set up on this server.");
  const req = await verifySignedRequest("tesoro-admin", STEPS, body, authorization, { nonces, env, now });
  if (!deps.admins.includes(req.address.toBase58())) throw new DemoHttpError(403, "forbidden", "Not allowed.");
  const nowSecs = Math.floor(now / 1000);
  const tournaments = reviewTournaments(nowSecs, await deps.windows());
  const inputs = await deps.load(tournaments.map((s) => s.number));
  return { now: nowSecs, tournaments, flags: reviewFlags(inputs) };
}
