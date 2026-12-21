import { Swords, Trophy, Wallet } from "lucide-react";
import { Pipeline } from "@/components/docs/visual";
import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";
import Link from "next/link";

export const metadata: Metadata = { title: "Tournament", alternates: { canonical: "/docs/tournament" } };

export default function Page() {
  return (
    <DocPage href="/docs/tournament" hero={<Pipeline label="Win in public then Check the draw then Receive USDO" items={[
      { icon: Swords, title: "Win in public", body: "Earn TXP.", tone: "sapphire" },
      { icon: Trophy, title: "Check the draw", body: "Each TXP is one chance.", tone: "violet" },
      { icon: Wallet, title: "Receive USDO", body: "Claim big prizes before the deadline.", tone: "amber" },
    ]} />}>
      <H2 id="txp">Every TXP counts</H2>
      <p>Ana has 500 TXP out of 10 million. Her chance at the grand prize is 1 in 20,000. Your odds are estimates until the final count. TXP only counts in the Tournament where you earn it. You cannot spend it.</p>
      <H2 id="pool">The Pool and the prizes</H2>
      <p>Every purchase adds to the Pool after the Purchase Fee. Each Tournament fixes its prize shares and Payout cap when it opens. The Tournament page shows how much the Pool and Rollover can pay. At a cap of 0.019 USDO per TXP, 10,000 TXP allows up to 190 USDO. Money above the cap and rounding leftovers roll forward.</p>
      <H2 id="timing">Which draw counts your win</H2>
      <p>Pairing sets your Tournament. In Railcar it is departure. A short grace period lets Matches finish after the end. If your result arrives after that window it counts toward the latest Tournament instead.</p>
      <H2 id="draw">How the draw works</H2>
      <p>After the grace period, the final count puts all TXP in one numbered line. Your TXP occupies a stretch of that line. After review, a verifiable random number picks a spot for each prize. The Player covering that spot wins. To check a draw yourself, open All winners on the Tournament page. With no TXP, the whole Pool rolls forward.</p>
      <H2 id="claims">Receiving a prize</H2>
      <p>Small prizes arrive automatically. You can win several. If you win the grand prize or another big prize, complete the ID check and claim before the deadline shown. Each Account and each person can receive only one big prize per Tournament. Duplicates, excluded wins and unclaimed prizes roll forward without another draw.</p>
      <p><Link href="/tournament">See your TXP and prizes</Link></p>
    </DocPage>
  );
}
