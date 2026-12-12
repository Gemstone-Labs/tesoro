import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";

export const metadata: Metadata = { title: "Gemas and USDO", alternates: { canonical: "/docs/gemas" } };

export default function Page() {
  return (
    <DocPage href="/docs/gemas">
      <H2 id="gemas">Gemas are for play</H2>
      <p>One Gema costs $1. Buy whole Gemas with USDC or USDO on Solana. They never expire. You cannot transfer, sell or cash out Gemas. A private Match can move them to the winner.</p>
      <H2 id="usdo">Prizes arrive in USDO</H2>
      <p>USDO is Tesoro’s dollar token. The program holds at least 1 USDC in the Reserve for every USDO in circulation. Your USDO is in your Solana wallet. You can use it to buy Gemas or cash out at least 1 USDO at a time.</p>
      <H2 id="reserve">What happens on cash-out</H2>
      <p>The program burns the USDO you cash out. The Reserve sends you the corresponding USDC less the Cash-out Fee and sends that fee to Tesoro.</p>
    </DocPage>
  );
}
