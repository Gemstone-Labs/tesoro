import type { Metadata } from "next";
import Link from "next/link";
import { Callout, DataTable, DocPage, H2, H3 } from "@/components/docs/prose";
import { GameCards, Shot } from "@/components/docs/visual";
import { BRAND } from "@/lib/brand";
import { isHiddenGame } from "@/lib/games";

export const metadata: Metadata = { title: "Games and Matches", alternates: { canonical: "/docs/matches" } };

export default function Page() {
  const vg = !isHiddenGame("vanguard");
  return (
    <DocPage href="/docs/matches" hero={<GameCards />}>
      <H2 id="match">Choose your Match</H2>
      <p>Enter with 1, 5 or 10 Gemas. In the public Queue both Players spend their entries. A win earns 100 TXP per Gema of your entry. A win at 5 Gemas gives you 500 TXP for the <Link href="/docs/tournament">Tournament draw</Link>.</p>
      <p>Every Challenge is private. Challenge a friend or share a link. The winner takes both entries as Gemas. Neither Player earns TXP. There is no Match fee.</p>
      <p>A draw or abandoned Match returns both entries. If only one Player checks in, that Player wins. Practice is free and earns nothing.</p>
      <H2 id="listed">Listed Games</H2>
      <p>Only a listed version of a Game can award TXP in public play.</p>

      <H2 id="tables">Tables</H2>
      <p>
        Block Burst, Hold&apos;em, Trading Duel{vg ? " and Vanguard" : ""} play at a <b>Table</b> that is kept ready between Matches, so a Match starts fast and costs almost nothing to set up.
        A Table shows nothing from the Match before it: no old cards, picks, moves or secrets. Your Match is tied to exactly one Table, and your result is kept
        there until the ledger has settled it. If the network that runs the Tables is down, your entry is refundable on Solana after the Match&apos;s deadline.
      </p>


      <H2 id="finding-a-match">Finding an opponent</H2>
      <ul>
        <li>
          <b>Queue.</b> The waiting line for one game at one entry size. You are paired with the next entrant. You sit first, and the Match starts when someone joins.
        </li>
        <li>
          <b>Challenge.</b> Open a Match for a specific opponent and send them a link. The link is the only way a Challenge reaches them: {BRAND.name} does not
          deliver it for you.
        </li>
        <li>
          <b>Practice.</b> Each game has a practice mode against a local bot that costs nothing and has no stakes.
        </li>
      </ul>

      <H2 id="block-puzzle">Block Burst</H2>
      <p>
        A live puzzle. You and your opponent play <b>the same pieces at the same time</b>, so your scores are directly comparable. Each run lasts 90
        seconds. The higher score wins.
      </p>
      <ul>
        <li>
          <b>Before the run.</b> Once you are paired, you have 60 seconds to check in, then the pieces are drawn, then a 10 second countdown. Stay on the
          page: a paired Player who does not check in loses the Match, and if neither does, both entries are refunded.
        </li>
        <li>
          <b>If the Player who opened the Match is away.</b> In every game the Match starts only once their page is open. If they are not back within 5
          minutes, both entries are refunded. The same holds for Challenges.
        </li>
        <li>The pieces are generated for the Match, and nobody, including you, can see them before the countdown ends.</li>
        <li>Your score is not something you report. It is what the game program calculates by replaying your moves, and an illegal move is rejected.</li>
        <li>You see your opponent&apos;s last seen score and number of moves, not their board. In the last 10 seconds both scores show as ?, and the final scores appear together at the end.</li>
        <li>A move counts if it reaches the Table within 3 seconds after time is up, to cover slow connections. Nothing later counts.</li>
        <li>If you reload or lose connection, you come back to your board with the real time left. Moves that landed before you dropped still count.</li>
        <li>Equal scores are a draw and both entries are refunded. If both Players made fewer than 5 moves and the scores are equal, it is a no-show and both entries are refunded.</li>
        <li>If the network that runs the Tables stops during a run, the Match is void and both entries are refunded in full.</li>
      </ul>

      <Shot name="block-puzzle" url={`${BRAND.domain}/play/…`} alt="A Block Burst run: the board, the three pieces and the score" caption="A Block Burst run. Both Players get the same pieces, at the same time." />

      <H2 id="holdem">Buckshot Hold&apos;em</H2>
      <p>
        Heads-up no-limit poker, played in real time, as one sit-and-go per Match. Both Players start with <b>1,500 Chips</b>. Hands repeat
        with rising blinds until one Player holds every Chip.
      </p>
      <ul>
        <li>Chips are only the scorekeeping inside a Match and have no value outside it. Your entry leaves your balance once, at the start, and the result is recorded once, at the end.</li>
        <li>You have 30 seconds for each action. Three missed turns in a row forfeit the Match.</li>
        <li>The deck is shuffled with randomness from both Players and a random-number service; nobody can see the deck, and your hole cards are visible only to you. Cards are revealed only at a showdown.</li>
      </ul>

      <Shot name="holdem" url={`${BRAND.domain}/play/…`} alt="A Hold'em table, heads-up, with the pot and action buttons" caption="Buckshot Hold'em. Only you see your hole cards." />

      <H2 id="trading-duel">Trading Duel</H2>
      <p>
        A real-time price grid for two. You and your opponent watch the same live SOL price. The
        grid has 12 columns of ten seconds and bands of price that follow the line. For each column you pick one box, and if the live line passes through it, you hit and
        score <b>100 points</b>.
      </p>
      <ul>
        <li>You get a 30 second head start before the line enters the first column. The Match is 12 columns long: two and a half minutes in all.</li>
        <li>You can change a pick for free until its column closes. A column closes ten seconds before the line reaches it, so you always pick ahead of the line, never on it.</li>
        <li>Your picks stay hidden from your opponent until each column closes. Then both picks for it are shown, and the two of you race column by column.</li>
        <li>A column with no pick scores nothing. A hit means the line touched your box at any moment during the column.</li>
        <li>At the end, more points wins. Equal points, including neither Player picking, are a draw and both entries are refunded.</li>
      </ul>

      {vg && (
        <>
      <H2 id="vanguard">Vanguard</H2>
      <p>
        Blitz Stratego for two: 20 pieces each on a 10 by 10 desert board, the US Army against the Royal Italian Army, with your side drawn at random.
        Capture the enemy <b>Supply Truck</b> to win.
      </p>
      <ul>
        <li>Your pieces&apos; ranks are visible only to you. An enemy piece shows its rank only once it has fought, and a piece that loses an attack is never shown.</li>
        <li>You have 10 seconds for each move. Three missed turns in a row lose the Match, and any move resets the count.</li>
        <li>A Dust Storm blows once per Match and shifts one row or column of the board a square. Raiding the enemy depot with a one-square step earns a Two-Step Turn: two single-square steps in one turn.</li>
        <li>A Landmine beats every attacker and stays. Engineers no longer clear them.</li>
        <li>Every Match ends: after the time or move limit, the higher total of surviving ranks wins, then the higher piece count. A Major that dug in counts as a Landmine (0) and a General of the Army that became a Spy counts 1. An exact tie is a draw, and a draw refunds both entries.</li>
      </ul>
      <p>Every rank has a power:</p>
      <DataTable
        head={["Rank", "Power"]}
        rows={[
          ["Spy", "Beats the 10, whichever of the two attacks."],
          ["Recon", "Runs any distance in a straight line."],
          ["Engineer", "Blast: blows up and turns every piece around it face up, yours and theirs."],
          ["Sergeant", "Slides diagonally any distance, never straight."],
          ["Lieutenant", "Jump: hops one piece in a straight line onto the empty or enemy square behind it."],
          ["Captain", "Steps one square in any of 8 directions."],
          ["Major", "Dig in: becomes a Landmine for good. Your opponent can't tell which piece."],
          ["Colonel", "Rescue: blows up, and your Supply Truck jumps onto its square."],
          ["General", "Steps one square, or jumps straight across a wadi."],
          ["General of the Army", "Become a Spy: turns into a Spy for good, free with your move. Your opponent can't tell."],
        ]}
      />
      <p>
        A Dig in uses your turn and counts as a missed turn. Your opponent sees that a Major dug in, never which one. Blast, Rescue and Dig in use your turn and can&apos;t be used inside a Two-Step Turn.
        The <Link href="/docs/fairness#hidden-information">hidden information</Link> note says what stays secret.
      </p>

        </>
      )}

      <H3 id="chips">Chips are not Gemas</H3>
      <p>
        In Hold&apos;em, Chips are the in-match score units (Trading Duel scores points the same way). They never become Gemas or leave the Match. Gemas enter a Match once and
        leave once; Chips are only the scorekeeping in between.
      </p>

      <Callout kind="note" title="Seeing a Match you are not in">
        <p>
          Anyone can open a Match page and see both Players, the scores or the result, the entry and the TXP earned. Hidden information, such as your cards
          or your picks before their column closes, are shown only to you until the Match is over.
        </p>
      </Callout>
    </DocPage>
  );
}
