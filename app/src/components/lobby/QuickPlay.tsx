"use client";

import { useState } from "react";
import { Button, EntryPicker, ENTRY_SIZES } from "@/components/ui";
import { QUICK_PLAY_GAMES } from "@/lib/games";
import { GAME_NAMES } from "@/lib/mock";
import type { EntrySize, GameId } from "@/lib/mock";
import { quickPlayHref } from "./quick-play-link";

/** What the section shows: which Games are ticked, the entry and where Quick play goes. Kept apart from the state so its look can be swapped. */
export function QuickPlayView({ chosen, entry, onToggle, onEntry }: { chosen: ReadonlySet<GameId>; entry: EntrySize; onToggle: (g: GameId) => void; onEntry: (e: EntrySize) => void }) {
  const ready = chosen.size > 0;
  return (
    <section className="quick-play" aria-labelledby="quick-play-h">
      <h2 id="quick-play-h" className="h-section">Quick play</h2>
      <p className="meta">Tick the Games you will play. You join an open Match in any of them. If none is open, you open one in the Game with the most Players waiting and wait there.</p>
      <fieldset className="quick-games">
        <legend className="sr-only">Games to search</legend>
        {QUICK_PLAY_GAMES.map((g) => (
          <label key={g} className="quick-game">
            <input type="checkbox" checked={chosen.has(g)} onChange={() => onToggle(g)} />
            <span className="cut cut-chip">{GAME_NAMES[g]}</span>
          </label>
        ))}
      </fieldset>
      <EntryPicker value={entry} onChange={onEntry} legend="Quick play entry" />
      <Button variant="money" block href={ready ? quickPlayHref(chosen, entry) : undefined} disabled={!ready}>
        Quick play
      </Button>
      {!ready && <p className="meta">Tick at least one Game.</p>}
    </section>
  );
}

export function QuickPlay() {
  const [chosen, setChosen] = useState<ReadonlySet<GameId>>(() => new Set(QUICK_PLAY_GAMES));
  const [entry, setEntry] = useState<EntrySize>(ENTRY_SIZES[1]);
  const toggle = (g: GameId) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (!next.delete(g)) next.add(g);
      return next;
    });
  return <QuickPlayView chosen={chosen} entry={entry} onToggle={toggle} onEntry={setEntry} />;
}
