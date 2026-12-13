import { TriangleAlert, ShieldCheck } from "lucide-react";
import { Pipeline } from "@/components/docs/visual";
import { RAILCAR_SHOWN } from "@/lib/games";
import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";

export const metadata: Metadata = { title: "Risks and limits", alternates: { canonical: "/docs/risks" } };

export default function Page() {
  return (
    <DocPage href="/docs/risks" hero={<Pipeline label="Know the cost then Set a limit" items={[
      { icon: TriangleAlert, title: "Know the cost", body: "You may spend every Gema and win nothing.", tone: "sapphire" },
      { icon: ShieldCheck, title: "Set a limit", body: "Decide how much to play in seven days.", tone: "violet" },
    ]} />}>
      <H2 id="play">You can lose your entry</H2>
      <p>Gemas have no cash value. A public win earns TXP but does not guarantee a prize. You can finish a Tournament with no winnings. A private loss gives your entry to the winner. Only spend what you can afford to lose.</p>
      {RAILCAR_SHOWN && (
        <>
          <H2 id="railcar">Railcar</H2>
          <p>Railcar&apos;s Crash point is random. A Player&apos;s Brake is secret until the ride ends. There is no automatic Jump if you disconnect. Only the last three off are paid in TXP. If nobody Jumps before Impact, everyone gets their entry back.</p>
        </>
      )}
      <H2 id="draw">Draws and deadlines</H2>
      <p>Draws can be delayed. Big prizes require an ID check and a claim before the deadline. An unclaimed prize rolls forward.</p>
      <H2 id="software">Software and token risks</H2>
      <p>Software errors, upgrades, wallet access problems or network outages can delay play or cause losses. The Reserve holds USDC. If USDC loses value, USDO can lose value too. Solana transactions are public and final.</p>
      <H2 id="limits">Take a break</H2>
      <p>Your Account lets you set an Entry Limit, take a Break or choose Self-Exclusion. Cashing out USDO remains available.</p>
    </DocPage>
  );
}
