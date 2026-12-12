import { redirect } from "next/navigation";

/** The Leaderboard became the Tournament page. */
export default function LeaderboardPage() {
  redirect("/tournament");
}
