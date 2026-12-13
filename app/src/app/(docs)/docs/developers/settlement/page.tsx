import { Swords, Layers, Trophy } from "lucide-react";
import { Pipeline } from "@/components/docs/visual";
import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";

export const metadata: Metadata = { title: "How settlement works", alternates: { canonical: "/docs/developers/settlement" } };

export default function Page() {
  return (
    <DocPage href="/docs/developers/settlement" hero={<Pipeline label="Game then Core then Tournament" items={[
      { icon: Swords, title: "Game", body: "Report the result.", tone: "sapphire" },
      { icon: Layers, title: "Core", body: "Settle entries and record TXP.", tone: "violet" },
      { icon: Trophy, title: "Tournament", body: "Seal the records and draw.", tone: "amber" },
    ]} />}>
      <H2 id="match">Settling a Match</H2>
      <p>Players agree on the Game, build, entry and privacy at entry. The Game submits the result to tesoro_core. A decisive public result burns both entries and updates the winner’s TXP record in the same transaction. A Challenge transfers both entries to the winner. A draw or abandonment returns both entries.</p>
      <H2 id="draw">Verifying a draw</H2>
      <p>Sealing fixes the ordered TXP records and their fingerprint on Solana. After review the program requests randomness from MagicBlock. If it does not arrive, the preset fallback windows allow ORAO. The program derives one spot per prize from the program ID, Tournament number, randomness, prize number and attempt. Check the draw compares the records and winners against the on-chain result.</p>
    </DocPage>
  );
}
