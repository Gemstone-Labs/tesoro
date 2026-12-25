import { EnterMatch } from "@/components/match/EnterMatch";
import { FreeChallenge } from "@/components/match/FreeChallenge";
import { FREE_PREFIX } from "@/lib/friends/free";
import type { Metadata } from "next";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Challenge · ${BRAND.name}` };

/**
 * A Challenge link. A paid one shows the Challenge and joins it once the Player taps Accept Challenge; the page reads the
 * Match by its key and says so when the segment names none. A `free-<id>` link is a Free Challenge, which has no Match.
 */
export default async function JoinChallengePage({ params }: PageProps<"/play/challenge/[match]">) {
  const { match } = await params;
  if (match.startsWith(FREE_PREFIX)) return <FreeChallenge key={match} id={match.slice(FREE_PREFIX.length)} />;
  return <EnterMatch kind="challenge-join" id={match} />;
}
