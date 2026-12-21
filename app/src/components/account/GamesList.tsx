import Image from "next/image";
import { art } from "@/lib/art";
import { GAME_NAMES } from "@/lib/mock";
import type { GameId } from "@/lib/mock";

/** The Games a Player plays most (`topGames`): the share won as a bar, and the record as won–lost. */
export function GamesList({ games }: { games: { game: GameId; matches: number; wins: number }[] }) {
  if (games.length === 0) return null;
  return (
    <section className="cut cut-card pa-games" aria-labelledby="pa-games-h">
      <h2 id="pa-games-h" className="pa-title">Games</h2>
      <ul>
        {games.map((g) => (
          <li key={g.game}>
            <Image className="pa-thumb" src={art.thumb[g.game]} alt="" width={44} height={44} />
            <span>
              <b>{GAME_NAMES[g.game]}</b>
              <span className="pa-bar" aria-hidden="true">
                <i style={{ width: `${(g.wins / g.matches) * 100}%` }} />
              </span>
            </span>
            <b className="tnum">
              <span aria-hidden="true">{g.wins}–{g.matches - g.wins}</span>
              <span className="sr-only">{g.wins} won, {g.matches - g.wins} lost</span>
            </b>
          </li>
        ))}
      </ul>
    </section>
  );
}
