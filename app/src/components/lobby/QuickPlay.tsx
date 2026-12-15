"use client";

import Link from "next/link";
import { useState } from "react";
import { AlertIcon, Button, EntryPicker } from "@/components/ui";
import { QUICK_PLAY_GAMES } from "@/lib/games";
import { fmtEntryUsd } from "@/lib/format";
import { GAME_NAMES } from "@/lib/mock";
import type { EntrySize, GameId } from "@/lib/mock";
import { plainError } from "@/lib/errors";
import { useQuickPlaySetting } from "@/lib/quick-play-client";
import type { QuickPlaySetting } from "@/lib/quick-play-setting";
import { useMyAccountKey } from "@/components/account/EditProfileSheet";
import { quickPlayHref } from "./quick-play-link";
import "./quick-play.css";

/** The Play page's one Quick play button: enters with the Player's setting (null while it is read) and links to where it is changed. */
export function QuickPlayButtonView({ setting, changeHref }: { setting: QuickPlaySetting | null; changeHref: string | null }) {
  return (
    <div className="quick-play">
      <Button variant="money" block href={setting ? quickPlayHref(setting.games, setting.entry) : undefined} disabled={!setting}>
        {setting ? `Quick play · ${fmtEntryUsd(setting.entry)}` : "Quick play"}
      </Button>
      {changeHref && (
        <Link href={changeHref} className="quick-change">
          Change Games and entry
        </Link>
      )}
    </div>
  );
}

export function QuickPlay() {
  const { setting } = useQuickPlaySetting();
  const me = useMyAccountKey();
  return <QuickPlayButtonView setting={setting} changeHref={me ? `/account/${me}#quick-play` : null} />;
}

/** The Account page's Quick play section: which head-to-head Games it may use and its entry. Kept apart from the state so its look can be swapped. */
export function QuickPlaySettingsView({
  games,
  entry,
  onToggle,
  onEntry,
  onSave,
  busy,
  changed,
  error,
}: {
  games: ReadonlySet<GameId>;
  entry: EntrySize;
  onToggle: (g: GameId) => void;
  onEntry: (e: EntrySize) => void;
  onSave: () => void;
  busy: boolean;
  changed: boolean;
  error: string | null;
}) {
  const last = games.size === 1;
  return (
    <section id="quick-play" className="cut cut-card quick-settings" aria-labelledby="quick-settings-h">
      <h2 id="quick-settings-h" className="pa-lab">Quick play</h2>
      <p className="meta">Quick play on the Play page joins an open Match in any of these Games at this entry. If none is open, it opens one in the Game with the most Players waiting.</p>
      <fieldset className="quick-games">
        <legend className="sr-only">Games Quick play may use</legend>
        {QUICK_PLAY_GAMES.map((g) => (
          <label key={g} className="quick-game">
            <input type="checkbox" checked={games.has(g)} disabled={last && games.has(g)} onChange={() => onToggle(g)} />
            <span className="cut cut-chip">{GAME_NAMES[g]}</span>
          </label>
        ))}
      </fieldset>
      {last && <p className="meta">At least one Game stays on.</p>}
      <EntryPicker value={entry} onChange={onEntry} legend="Quick play entry" />
      {error && (
        <div className="status err" role="alert">
          <AlertIcon /> {error}
        </div>
      )}
      <Button block onClick={onSave} disabled={!changed || busy}>
        {busy ? "Saving" : "Save"}
      </Button>
    </section>
  );
}

/** Your own Account only. */
export function QuickPlaySettings() {
  const { setting, save } = useQuickPlaySetting();
  const [games, setGames] = useState<ReadonlySet<GameId> | null>(null);
  const [entry, setEntry] = useState<EntrySize | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!setting) return null;
  const shownGames = games ?? new Set(setting.games);
  const shownEntry = entry ?? setting.entry;
  const picked = QUICK_PLAY_GAMES.filter((g) => shownGames.has(g));
  const changed = shownEntry !== setting.entry || picked.join() !== setting.games.join();
  const toggle = (g: GameId) => {
    const next = new Set(shownGames);
    if (!next.delete(g)) next.add(g);
    if (next.size > 0) setGames(next);
  };
  const onSave = async () => {
    setBusy(true);
    setError(null);
    try {
      await save({ games: picked, entry: shownEntry });
      setGames(null);
      setEntry(null);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };
  return <QuickPlaySettingsView games={shownGames} entry={shownEntry} onToggle={toggle} onEntry={setEntry} onSave={() => void onSave()} busy={busy} changed={changed} error={error} />;
}
