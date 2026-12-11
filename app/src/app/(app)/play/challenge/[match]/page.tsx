import { EnterMatch } from "@/components/match/EnterMatch";

/** A Challenge link: opening it joins the Match. The join reads the Match by its key and says so when the segment names none. */
export default async function JoinChallengePage({ params }: PageProps<"/play/challenge/[match]">) {
  const { match } = await params;
  return <EnterMatch kind="challenge-join" id={match} />;
}
