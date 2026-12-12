import { Gem, Wallet } from "lucide-react";
import { Pipeline } from "@/components/docs/visual";
import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";
import Link from "next/link";

export const metadata: Metadata = { title: "Fees", alternates: { canonical: "/docs/fees" } };

export default function Page() {
  return (
    <DocPage href="/docs/fees" hero={<Pipeline label="Buy 20 Gemas then Cash out 100 USDO" items={[
      { icon: Gem, title: "Buy 20 Gemas", body: "At 15%, the fee is 3 USDC.", tone: "sapphire" },
      { icon: Wallet, title: "Cash out 100 USDO", body: "At 5%, you receive 95 USDC.", tone: "violet" },
    ]} />}>
      <H2 id="purchase">Purchase Fee</H2>
      <p>Buying 20 Gemas costs 20 USDC or 20 USDO. At a 15% Purchase Fee, Tesoro receives 3 USDC and the Pool gets 17 USDO. You receive all 20 Gemas. Check the current rate in Wallet before signing.</p>
      <H2 id="cash-out">Cash-out Fee</H2>
      <p>At a 5% Cash-out Fee, cashing out 100 USDO pays you 95 USDC and Tesoro 5 USDC. The Wallet shows the minimum you will receive. Both rates here are examples. Fees round up to the smallest token unit.</p>
      <H2 id="network-costs">Playing a Match</H2>
      <p>Tesoro takes no Match fee. Public entries are spent and private entries go to the winner. Tesoro can pay Solana network costs. If you pay them yourself, your wallet needs SOL.</p>
      <p><Link href="/wallet">Check your Wallet</Link></p>
    </DocPage>
  );
}
