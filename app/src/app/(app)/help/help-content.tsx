import Link from "next/link";
import type { ReactNode } from "react";
import { CLUSTER } from "@/lib/cluster-settings";
import { RAILCAR_SHOWN } from "@/lib/games";
import { ID_CHECK } from "@/lib/tournament/id-check";

export const STEPS = [
  { title: "Buy Gemas", text: "Pay with USDC, or with Cash from prizes. Each Gema costs $1.", href: "/wallet", cta: "Wallet" },
  { title: "Play a Match", text: "Use the Queue for TXP or send a private Challenge for Gemas.", href: "/play", cta: "Play" },
  { title: "Follow the draw", text: "Each TXP gives you one chance at each prize.", href: "/tournament", cta: "Tournament" },
  { title: "Cash out", text: "Use Cash from prizes to buy more Gemas, or cash it out as USDC.", href: "/wallet", cta: "Wallet" },
];

export const TOPICS: { id: string; title: string; qs: { q: string; a: ReactNode }[] }[] = [
  { id: "gemas", title: "Buying Gemas", qs: [
    { q: "What is a Gema?", a: <p>One Gema costs $1 and lets you enter a Match. Gemas never expire. You cannot cash them out or send them to someone else.</p> },
    { q: "What are the fees?", a: <p>Wallet shows the Purchase Fee and what goes into the Pool before you sign. A Cash-out Fee applies when you cash out as USDC. <Link href="/docs/fees">See examples</Link>.</p> },
  ] },
  { id: "matches", title: "Matches", qs: [
    { q: "How does a Match work?", a: <p>Enter with 1, 5 or 10 Gemas. In a public Match both entries are spent and the winner earns 100 TXP per Gema of their entry. A draw or abandoned Match returns both entries.</p> },
    {
      q: "Can I play a friend?",
      a: (
        <p>
          Choose Challenge. A private win pays both entries as Gemas, with no fee and no TXP. With a Friend you can also send a free
          Block Burst Challenge: no Gemas, no TXP and no prize chances, so it works with 0 Gemas. Only that Friend can accept it. You each
          play your 90 seconds when you like, within a day of accepting, and the result shows once you both have.
        </p>
      ),
    },
      {
        q: "How does Block Burst work?",
        a: (
          <>
            <p>
              You and your opponent play the same pieces at the same time for 90 seconds; the higher score wins. Nobody can see the pieces before
              the countdown ends, and your score is checked by replaying your moves, so it can&apos;t be faked.
            </p>
            <p>
              Stay on the page once you are paired: a Player who doesn&apos;t check in loses the Match. The full rules, including the 3 second
              grace after time is up and what happens if the network stops, are in the <Link href="/docs/matches#block-puzzle">Docs</Link>.
            </p>
          </>
        ),
      },
      {
        q: "How does Buckshot Hold'em work?",
        a: (
          <>
            <p>
              Real time, no limit. Each Player starts with 1,500 Chips, the blinds rise every hand, and you have 30 seconds per action. The last
              stack standing wins.
            </p>
            <p>
              Chips are scorekeeping inside the Match, not Gemas. If your opponent&apos;s clock runs out, you can claim the timeout.
            </p>
          </>
        ),
      },
      ...(RAILCAR_SHOWN
        ? [
          {
            q: "How does Railcar work?",
            a: (
              <>
                <p>
                  A ride for 5 to 100 Players. Everyone pays the same entry and boards one car with a bomb hidden inside, set to go off at a moment nobody knows. You choose
                  when to Jump. The last three Players off before it goes off share 50 TXP per Gema aboard. Each entry costs 1 Gema. Only the last three off earn TXP, so a Player who Jumps earlier loses their entry. If nobody Jumps, everyone gets their entry back.
                </p>
                <p>
                  The car warns you as the bomb nears, and any warning can be the last one. Each Player has one secret Brake. The odds, the warnings and the payouts are in
                  the <Link href="/docs/railcar">Docs</Link>.
                </p>
              </>
            ),
          }
          ]
        : []),
      {
        q: "How does Trading Duel work?",
        a: (
          <>
            <p>
              Pick where the price will be. Two Players watch the same live SOL price move across a
              grid of 12 columns, ten seconds each, with bands of price that scroll up and down to follow it. For every column you pick one box. If the line passes through your box
              while the column is live, you hit and score 100 points. After 12 columns, two and a half minutes, the higher score wins. Equal points is a draw and refunds both entries.
            </p>
            <p>
              You get a 30 second head start before the line enters the first column, and you can change a pick for free until its column closes.
              A column closes ten seconds before the line reaches it, so you always pick at least ten seconds ahead. Your picks stay hidden from your
              opponent until each column closes; then both picks for it are shown. Points are scorekeeping inside the Match, not Gemas.
            </p>
          </>
        ),
      },

  ] },
  { id: "tournament", title: "Tournament and prizes", qs: [
    { q: "How does the draw work?", a: <p>Each TXP is one chance per prize. Your Tournament page shows the planned prizes and your estimated chances. <Link href="/docs/tournament">Read the draw rules</Link>.</p> },
    { q: "How do I get paid?", a: <p>Small prizes arrive automatically as Cash in your Wallet. Cash is held as USDO, Tesoro’s dollar token. For a big prize, {ID_CHECK ? "complete the ID check and claim" : "claim it"} before the deadline. Cash out from $1.00 in Wallet; it is paid as USDC.</p> },
  ] },
  { id: "account", title: "Account", qs: [
    { q: "How do I sign in?", a: <p>Use your email or Solana wallet. Use the same method each time to reach your Account.</p> },
    // The answer is about test mode, so the question goes with it.
    ...(CLUSTER.id === "test" ? [{ q: "Is this real money?", a: <p>Not today. Tesoro is in test mode, so every dollar, Gema and prize here is test money with no real value. Never send real money to your test wallet.</p> }] : []),
  ] },
  { id: "trouble", title: "Troubleshooting", qs: [
    { q: "Why can’t I enter?", a: <p>Check your Gemas in Wallet and your Entry Limit, Break or Self-Exclusion in Account. Cash must be spent on Gemas before you play.</p> },
    { q: "My opponent never showed up", a: <p>If you checked in and they did not, you win. If neither of you checked in, both entries come back.</p> },
  ] },
];
