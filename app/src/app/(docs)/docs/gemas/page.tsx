import { Gem, Wallet } from "lucide-react";
import { Pipeline } from "@/components/docs/visual";
import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";

export const metadata: Metadata = { title: "Gemas and USDO", alternates: { canonical: "/docs/gemas" } };

export default function Page() {
  return (
    <DocPage href="/docs/gemas" hero={<Pipeline label="Gemas then USDO" items={[
      { icon: Gem, title: "Gemas", body: "Spend them to play.", tone: "sapphire" },
      { icon: Wallet, title: "USDO", body: "Use prize money to play or cash out.", tone: "violet" },
    ]} />}>
      <H2 id="gemas">Gemas are for play</H2>
      <p>One Gema costs $1. Buy whole Gemas with USDC or USDO on Solana. They never expire. You cannot transfer, sell or cash out Gemas. A private Match can move them to the winner.</p>
      <H2 id="usdo">Prizes arrive in USDO</H2>
      <p>USDO is Tesoro’s dollar token. The Reserve holds at least 1 USDC for every USDO in circulation. Your USDO is in your Solana wallet. You can use it to buy Gemas or cash out at least 1 USDO at a time.</p>
      <H2 id="reserve">What happens on cash-out</H2>
      <p>When you cash out, that USDO leaves circulation. The Reserve sends you the corresponding USDC less the Cash-out Fee and sends that fee to Tesoro.</p>
    </DocPage>
  );
}
