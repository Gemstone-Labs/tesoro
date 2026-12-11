import { EnterMatch } from "@/components/match/EnterMatch";

/** A Challenge link: shows the Challenge and joins it once the Player taps Accept Challenge. The page reads the Match by its key and says so when the segment names none. */
export default async function JoinChallengePage({ params }: PageProps<"/play/challenge/[match]">) {
  const { match } = await params;
  return <EnterMatch kind="challenge-join" id={match} />;
}
