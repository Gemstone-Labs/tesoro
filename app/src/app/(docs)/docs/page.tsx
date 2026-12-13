import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Gem, Layers, Percent, Route, ScrollText, ShieldCheck, Swords, Trophy, TriangleAlert,
  UserRound, Workflow, Cpu, TrainFront, FilePlus2, type LucideIcon } from "lucide-react";
import { RAILCAR_SHOWN } from "@/lib/games";
import { ALL_PAGES } from "@/components/docs/nav";
import { CHANGES } from "@/components/docs/changelog";
import { StartCards } from "@/components/docs/StartCards";
import { Cards, Row, Stats } from "@/components/docs/visual";
import type { Tone } from "@/components/docs/visual";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: "Overview", alternates: { canonical: "/docs" } };

type Item = { href: string; icon: LucideIcon; tone: Tone; tag: string };
type Group = { n: string; name: string; purpose: string; start: string; items: Item[] };

const GROUPS: Group[] = [
  {
    n: "01",
    name: "Start",
    purpose: `What ${BRAND.name} is, the whole loop in five steps, and how you sign in.`,
    start: "/docs/how-it-works",
    items: [
      { href: "/docs/how-it-works", icon: Workflow, tone: "sapphire", tag: "the loop" },
      { href: "/docs/accounts", icon: UserRound, tone: "rose", tag: "sign in" },
    ],
  },
  {
    n: "02",
    name: "Wallet",
    purpose: "Buy Gemas with USDC or USDO and see how much you receive when you cash out.",
    start: "/docs/gemas",
    items: [
      { href: "/docs/gemas", icon: Gem, tone: "emerald", tag: "play · prizes" },
      { href: "/docs/fees", icon: Percent, tone: "emerald", tag: "purchase · cash out" },
    ],
  },
  {
    n: "03",
    name: "Play",
    purpose: "Choose a Game, join the Queue or invite a friend to a private Match.",
    start: "/docs/matches",
    items: [
      { href: "/docs/matches", icon: Swords, tone: "sapphire", tag: "queue · challenge · practice" },
      ...(RAILCAR_SHOWN ? [{ href: "/docs/railcar", icon: TrainFront, tone: "amber" as const, tag: "board · jump" }] : []),
    ],
  },
  {
    n: "04",
    name: "Tournament",
    purpose: "See how a public win earns chances in the draw and how to claim a prize.",
    start: "/docs/tournament",
    items: [{ href: "/docs/tournament", icon: Trophy, tone: "emerald", tag: "TXP · draw · prizes" }],
  },
  {
    n: "05",
    name: "Fairness and limits",
    purpose: "Check a result, understand the risks and set your own limits.",
    start: "/docs/fairness",
    items: [
      { href: "/docs/fairness", icon: ShieldCheck, tone: "violet", tag: "privacy · results" },
      { href: "/docs/risks", icon: TriangleAlert, tone: "amber", tag: "limits · trust" },
    ],
  },
  {
    n: "06",
    name: "Developers",
    purpose: "The pieces, the program IDs, and how a Game settles.",
    start: "/docs/developers",
    items: [
      { href: "/docs/developers", icon: Layers, tone: "violet", tag: "architecture" },
      { href: "/docs/developers/programs", icon: ScrollText, tone: "sapphire", tag: "program ids" },
      { href: "/docs/developers/settlement", icon: Route, tone: "amber", tag: "settle_match" },
      { href: "/docs/developers/rollups", icon: Cpu, tone: "violet", tag: "magicblock per" },
      { href: "/docs/developers/list", icon: FilePlus2, tone: "violet", tag: "apply" },
    ],
  },
];

const page = (href: string) => ALL_PAGES.find((p) => p.href === href)!;

const BUILT_ON: [string, string][] = [
  ["Solana", "#9945ff"],
  ["Privy", "#d98c22"],
];

export default function Page() {
  return (
    <div className="docs-index">
      <section className="dx-hero" aria-labelledby="docs-title">
        <div>
          <p className="dx-eyebrow">Documentation</p>
          <h1 id="docs-title">{BRAND.name} Docs</h1>
          <p className="dx-hero-lede">
            Buy Gemas and play a Match. <b>Public wins earn TXP for the Tournament draw.</b> Private wins earn Gemas.
          </p>
          <Stats
            items={[
              { value: "$1", label: "per Gema" },
              { value: "2", label: "Players per duel" },
              { value: "100", label: "TXP per Gema on a public duel win" },
              { value: "1", label: "big prize per person per Tournament" },
              { value: "1 USDO", label: "minimum cash-out" },
            ]}
          />
        </div>
        <StartCards />
      </section>

      <section className="dx-band" aria-labelledby="what-is">
        <h2 id="what-is">What is {BRAND.name}?</h2>
        <p className="dx-band-big">Ana buys 5 Gemas for 5 USDC. Here are three ways she can play.</p>
        <Cards
          items={[
            { tag: "Practice", title: "Try a Game", icon: Swords, tone: "sapphire", body: "Ana plays for free. She keeps all 5 Gemas and earns no TXP." },
            { tag: "Queue", title: "Play for TXP", icon: Trophy, tone: "amber", body: "Ana spends 1 Gema on a public Match. She wins 100 TXP for the draw and has 4 Gemas left. A prize is never guaranteed." },
            { tag: "Challenge", title: "Play a friend", icon: Gem, tone: "emerald", body: "Ana and Ben each enter for 1 Gema. If Ana wins, she takes both entries and ends with 6 Gemas. Neither earns TXP." },
          ]}
        />
        <div className="dx-works" aria-label="Built on">
          <span>Built on</span>
          {BUILT_ON.map(([n, c]) => (
            <span key={n} className="dx-chip" style={{ ["--c" as string]: c }}>
              {n}
            </span>
          ))}
        </div>
      </section>

      <section aria-labelledby="read">
        <h2 id="read" className="dx-log-h">
          Read it your way
        </h2>
        <div className="dx-groups">
          {GROUPS.map((g) => (
            <div key={g.n} className="dx-group" id={`g-${g.n}`}>
              <div className="dx-group-l">
                <h2>
                  <span>{g.n}</span>
                  {g.name}
                </h2>
                <p>{g.purpose}</p>
                <Link href={g.start} className="dx-start-more tap-area">
                  Start with <code>{page(g.start).title}</code> <ArrowRight aria-hidden />
                </Link>
              </div>
              <div className="dx-group-r">
                {g.items.map((it) => (
                  <Row key={it.href} href={it.href} icon={it.icon} tone={it.tone} tag={it.tag} title={page(it.href).title} body={page(it.href).summary} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="changed">
        <h2 id="changed" className="dx-log-h">
          What changed recently
        </h2>
        <ul className="dx-log">
          {CHANGES.map((c) => (
            <li key={c.title}>
              {c.href ? (
                <Link href={c.href}>
                  <time dateTime={c.iso}>{c.date}</time>
                  <span>
                    <b>{c.title}</b>
                    {c.body}
                  </span>
                  <ArrowRight aria-hidden />
                </Link>
              ) : (
                <>
                  <time dateTime={c.iso}>{c.date}</time>
                  <span>
                    <b>{c.title}</b>
                    {c.body}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
        <p className="dx-hero-note">
          Stuck on something in the app? The <Link href="/help">Help page</Link> answers common questions in short form.
        </p>
      </section>
    </div>
  );
}
