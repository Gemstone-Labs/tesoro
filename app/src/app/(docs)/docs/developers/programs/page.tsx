import { Layers, Search } from "lucide-react";
import { Pipeline } from "@/components/docs/visual";
import type { Metadata } from "next";
import { Addr, DocPage, explorer, H2 } from "@/components/docs/prose";
import { PROGRAMS } from "@/components/docs/StartCards";

export const metadata: Metadata = { title: "Programs and addresses", alternates: { canonical: "/docs/developers/programs" } };

export default function Page() {
  return (
    <DocPage href="/docs/developers/programs" hero={<Pipeline label="Solana devnet then Explorer" items={[
      { icon: Layers, title: "Solana devnet", body: "Use test funds only.", tone: "sapphire" },
      { icon: Search, title: "Explorer", body: "Check the program ID and latest upgrade.", tone: "violet" },
    ]} />}>
      <H2 id="programs">Solana programs</H2>
      <p>The game programs settle through tesoro_core. The explorer links below use Solana devnet. Test funds have no real value.</p>
      <p>On 12 December 2026 we verified the devnet network and USDC mint. The paid-entry Config was absent. These are the target addresses for the upgrade.</p>
      {PROGRAMS.map(([name, id]) => <Addr key={name} label={name} value={id} href={explorer(id)} />)}
    </DocPage>
  );
}
