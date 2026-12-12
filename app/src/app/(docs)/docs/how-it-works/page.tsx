import { Gem, Swords, Trophy } from "lucide-react";
import { Pipeline } from "@/components/docs/visual";
import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";

export const metadata: Metadata = { title: "How Tesoro works", alternates: { canonical: "/docs/how-it-works" } };

export default function Page() {
  return (
    <DocPage href="/docs/how-it-works" hero={<Pipeline label="Buy Gemas then Play a Match then Follow the draw" items={[
      { icon: Gem, title: "Buy Gemas", body: "Pay with USDC or USDO.", tone: "sapphire" },
      { icon: Swords, title: "Play a Match", body: "Win TXP in public or Gemas in private.", tone: "violet" },
      { icon: Trophy, title: "Follow the draw", body: "Check the Tournament for prizes.", tone: "amber" },
    ]} />}>
      <H2 id="buy">Buy Gemas</H2>
      <p>Ana buys 20 Gemas with 20 USDC. Ben buys 10 with 10 USDC. With a 15% Purchase Fee, Tesoro receives 4.50 USDC and 25.50 USDO goes into the Tournament Pool. The Wallet shows the actual fee before you buy.</p>
      <H2 id="public">Play for TXP</H2>
      <p>Ana and Ben each enter a public Block Burst Match for 5 Gemas. Both spend their entries. Ana wins 500 TXP for the draw. She has 15 Gemas left and Ben has 5.</p>
      <H2 id="private">Challenge a friend</H2>
      <p>They play a private Match for 5 Gemas each. Ben wins both entries. They now have 10 Gemas each. Ana keeps her 500 TXP. The Challenge adds no TXP.</p>
      <H2 id="win">Follow the draw</H2>
      <p>The Tournament page shows the Pool, planned prizes and estimated chances. If Ana wins a small prize, USDO goes straight to her wallet. She can spend it on Gemas or cash out to USDC.</p>
    </DocPage>
  );
}
