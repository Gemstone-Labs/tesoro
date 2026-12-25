import { TrainFront, Timer, Trophy } from "lucide-react";
import { Pipeline } from "@/components/docs/visual";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DataTable, DocPage, H2 } from "@/components/docs/prose";
import { BRAND } from "@/lib/brand";
import { fmtGemas } from "@/lib/format";
import {
  COUNTDOWN_SECONDS,
  ENTRY_GEMAS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  chanceRows,
  crashOdds,
  payoutRows,
  tellOdds,
  tellRows,
  workedExample,
} from "@/games/railcar/rules";
import { RAILCAR_SHOWN } from "@/lib/games";

export const metadata: Metadata = { title: "Railcar", alternates: { canonical: "/docs/railcar" } };

const g = (n: bigint) => fmtGemas(Number(n));

export default function Page() {
  if (!RAILCAR_SHOWN) notFound();
  const odds = crashOdds();
  const tells = tellRows();
  const tellFacts = tellOdds();
  const w = workedExample();
  const p = w.txp;
  const pastMinute = Math.round(odds.pastMinuteOneIn / 10) * 10;
  return (
    <DocPage href="/docs/railcar" hero={<Pipeline label="Board then Jump then Earn TXP" items={[
      { icon: TrainFront, title: "Board", body: "Spend Gemas to ride.", tone: "sapphire" },
      { icon: Timer, title: "Jump", body: "Get off before Impact.", tone: "violet" },
      { icon: Trophy, title: "Earn TXP", body: "Finish among the last three to Jump.", tone: "amber" },
    ]} />}>
      <H2 id="ride">A ride</H2>
      <p>
        Railcar is a Game for {MIN_PLAYERS} to {MAX_PLAYERS} Players. Everyone pays the same <b>entry of {g(ENTRY_GEMAS)} Gema</b> and boards one car with a <b>Bomb</b> hidden
        inside it. Nobody knows when it goes off. Each Player chooses when to <b>Jump</b>. The last three Players off before the Bomb goes off (<b>Impact</b>) earn
        <b>TXP</b>. Everyone else earns nothing: a Player who Jumps earlier loses their entry, the same as a Player still aboard at Impact.
      </p>
      <p>
        <Link href="/play/railcar">Play Railcar</Link> or try it first with <Link href="/play/practice?game=railcar">Practice free</Link>.
      </p>

      <H2 id="boarding">Boarding</H2>
      <ul>
        <li>One Queue, one entry. You board the car that is boarding now.</li>
        <li>The car waits, with no time limit, until {MIN_PLAYERS} Players have boarded. The {COUNTDOWN_SECONDS} second countdown starts when the {MIN_PLAYERS}th boards, and anyone can still board until it ends.</li>
        <li>A car with {MAX_PLAYERS} Players leaves at once. The next Player boards the next car.</li>
        <li>You can step off any time before the car leaves and get your full entry back. The departure time is fixed when the {MIN_PLAYERS}th Player first boards and never restarts. If stepping off leaves fewer than {MIN_PLAYERS} aboard at that time, the car waits and leaves the moment another Player boards.</li>
        <li>Each Account holds one seat per car. One person may ride with several Accounts, each with its own Brake. A Player on a Break or under Self-Exclusion cannot board, and boarding counts against an Entry Limit.</li>
        <li>Starting a Break or Self-Exclusion while your car is still boarding steps you off it at once, with your full entry back.</li>
      </ul>

      <H2 id="prize">The TXP</H2>
      <p>
        Every entry is burned when the ride ends, and the car earns <b>50 TXP for each Gema aboard</b>. The last three Players off share it: 60% / 25% / 15% of the TXP, 70% / 30%
        when only two Jumped, all of it when one did. Each share is rounded down and the leftover goes to the last Player off. With {w.aboard} Players at {g(ENTRY_GEMAS)} Gema the car
        earns {w.txpBudget.toString()} TXP, and it is shown on the car for the whole ride.
      </p>
      <p>
        Each Player who Jumps drops their entry onto the pile beside the TXP. The pile shows whose entries are already out of the car. If nobody Jumps there is nothing to share: every
        entry goes back.
      </p>

      <H2 id="crash-point">The Crash point</H2>
      <p>
        The <b>Crash point</b> is where the Bomb goes off. It is drawn at random when the car leaves, and nobody can know it during the ride: not Players, not {BRAND.name}, not
        an outsider watching. The Bomb is never shown. The Crash point is published when the ride ends so anyone can check it: every finished ride&apos;s page (from your
        Matches) shows the crash point, each Tell&apos;s lead, every Brake and the draw, and replays the ride with these rules against what was paid: every place and the TXP each earned.
      </p>
      <p>The odds, measured at full speed, are published:</p>
      <ul>
        <li>There is no Bomb in the first {odds.safeSeconds} seconds.</li>
        <li>After that the chance that it goes off in the next second rises steadily with every second the car has run:</li>
      </ul>
      <DataTable head={["Car running for", "Chance it goes off in the next second"]} rows={chanceRows()} />
      <ul>
        <li>Half of all rides are over by {odds.medianSeconds} seconds, and about 9 in 10 by {odds.nineInTenSeconds} seconds.</li>
        <li>About 1 ride in {pastMinute} passes a minute, and none passes {odds.certainSeconds / 60} minutes.</li>
        <li>The clock alone does not tell you when the Bomb goes off. The Tells are the warnings.</li>
      </ul>

      <H2 id="tells">Tells</H2>
      <p>
        The car warns you as the Bomb nears, with up to three Tells shown on the car itself. The first Tell shows on every ride. The other two each show on some rides only, and
        a Tell that does not show is never announced: after any Tell, the Bomb can go off with no further warning. A Tell that shows starts a random time before the Bomb,
        inside its published range.
      </p>
      <DataTable head={["Tell", "You hear", "Shows on", "Starts before the Bomb"]} rows={tells.map((t) => [t.name, t.sound, t.shows, t.range])} />
      <ul>
        <li>When the White-hot Tell shows, it comes at least {tellFacts.sparksFloorSeconds} seconds ahead.</li>
        <li>On {tellFacts.screwsOnly} the Glow is the only Tell.</li>
        <li>A few false Glows show early in a ride. They look and sound exactly like the real one, so counting them alone does not work.</li>
        <li>A ride that is shorter than a Tell&apos;s range starts that Tell when the car leaves.</li>
      </ul>

      <H2 id="jump">Jump</H2>
      <p>
        You can Jump at any moment while aboard. Jumps are ordered as the game receives them, so two Jumps never share a place. A Jump that arrives after Impact counts as still
        aboard, so nobody Jumps after seeing the blast. There is no automatic Jump: if your connection drops, you stay aboard, and the same rule holds for everyone.
      </p>
      <p>
        Only the last three Jumps are paid. Jump before them and you get nothing back: your entry stays on the pile, exactly as if you had stayed aboard. After you Jump, the
        screen shows your place so far, and how many have Jumped after you.
      </p>

      <H2 id="brake">Brake</H2>
      <p>
        Each Player has one Brake per ride, usable only while aboard. It halves the car&apos;s speed for {odds.brakeSeconds} seconds, which buys time once a Tell says the Bomb is
        close. The Brake is secret: the car slows for everyone, but only that Player sees it. Nobody sees speed or distance on their screen.
      </p>
      <ul>
        <li>A Brake pressed during another adds {odds.brakeSeconds} seconds more at half speed. Brakes extend each other; the car is never slower than half speed.</li>
        <li>The Crash point and the Tells stay at the same places on the track. A Brake changes when they arrive, not where.</li>
        <li>No ride lasts more than 10 minutes.</li>
        <li>When the ride ends, every Brake is published with the Crash point.</li>
      </ul>

      <H2 id="payout">Who is paid</H2>
      <p>
        No fee is taken from a Railcar ride. Only the last three Players off earn TXP, and nobody wins Gemas: the entries of everyone who rode are burned. What the TXP is split by who left last:
      </p>
      <DataTable head={["Players who Jumped", "Split of the TXP (last off first)"]} rows={payoutRows()} />
      <p>
        If nobody Jumps, every entry is refunded.
      </p>

      <H2 id="example">A worked example</H2>
      <p>
        Ana, Ben, Cy, Dee and Eve each enter {g(w.entry)} Gema, so the car earns {w.txpBudget.toString()} TXP. Ana Jumps at 8 seconds: her entry drops onto the pile and she earns nothing.
        Cy, then Ben, then Dee Jump between 27 and 29 seconds. Eve is still aboard at Impact.
      </p>
      <DataTable
        head={["Player", "Result", "TXP"]}
        rows={[
          ["Dee", "Last off", p.Dee.toString()],
          ["Ben", "Second-last off", p.Ben.toString()],
          ["Cy", "Third-last off", p.Cy.toString()],
          ["Ana", "Jumped early", p.Ana.toString()],
          ["Eve", "Aboard at the blast", p.Eve.toString()],
        ]}
      />
      <p>The TXP left over from rounding goes to the last off. Had Ana held on and been aboard at Impact too, every number would be the same.</p>

      <H2 id="outages">If the network stops</H2>
      <p>
        If the network that runs the ride slows to under half its normal speed for {odds.brakeSeconds} seconds, the ride is void: every entry is refunded in full.
        If every Player&apos;s page is closed, the ride still ends and pays on its own.
      </p>

      <H2 id="practice">Practice</H2>
      <p>
        Practice rides the same car with 9 simulated riders, on the same odds, Tells and Brake. It runs on your device: no sign-in, nothing staked, nothing sent. The car leaves
        at once, and the Result shows the TXP it would have earned.
      </p>
    </DocPage>
  );
}
