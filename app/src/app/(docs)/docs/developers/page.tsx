import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";

export const metadata: Metadata = { title: "Architecture", alternates: { canonical: "/docs/developers" } };

export default function Page() {
  return (
    <DocPage href="/docs/developers">
      <H2 id="core">The ledger</H2>
      <p>tesoro_core tracks Gemas, the USDC Reserve, USDO supply, Matches and Tournament records on Solana. Game programs decide results. Only listed builds can award public TXP.</p>
      <H2 id="privacy">Game state</H2>
      <p>Game programs can delegate private play to MagicBlock. Final results return to Solana for settlement. The keeper helps finish Matches, seal TXP and pay prizes. Anyone can submit the public draw steps.</p>
    </DocPage>
  );
}
