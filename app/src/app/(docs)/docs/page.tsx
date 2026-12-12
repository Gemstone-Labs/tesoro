import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";
import { StartCards } from "@/components/docs/StartCards";
import Link from "next/link";

export const metadata: Metadata = { title: "Overview", alternates: { canonical: "/docs" } };

export default function Page() {
  return (
    <DocPage href="/docs">
      <H2 id="start">Your first Match</H2>
      <p>Ana buys 5 Gemas for 5 USDC. She joins a public Match for 1 Gema. She wins and earns 100 TXP. She has 4 Gemas left to play and 100 chances at each prize in this Tournament.</p>
      <H2 id="play">Choose who you play</H2>
      <p>Use the Queue to play for TXP. Send a Challenge to play a private Match for Gemas. You can try a Game in Practice for free.</p>
      <StartCards />
      <p><Link href="/docs/how-it-works">Follow a worked example</Link> or <Link href="/docs/tournament">see how the draw works</Link>.</p>
    </DocPage>
  );
}
