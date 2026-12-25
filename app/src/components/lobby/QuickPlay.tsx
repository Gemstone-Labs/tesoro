"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertIcon, Button, CheckIcon, EntryPicker, LockIcon } from "@/components/ui";
import { thumbOf } from "@/lib/art";
import { ENTRY_SIZES } from "@/lib/cluster-settings";
import { QUICK_PLAY_GAMES } from "@/lib/games";
import { fmtEntryUsd } from "@/lib/format";
import { PRACTICE_FREE, practiceHref } from "@/lib/game-params";
import { GAME_NAMES } from "@/lib/mock";
import type { EntrySize, GameId } from "@/lib/mock";
import { plainError } from "@/lib/errors";
import { useQuickPlaySetting } from "@/lib/quick-play-client";
import type { QuickPlaySetting } from "@/lib/quick-play-setting";
import type { QuickPlayRead } from "@/lib/quick-play-store";
import { useAccount } from "@/lib/account";
import { useMyAccountKey } from "@/components/account/EditProfileSheet";
import { winTxp } from "@/lib/tournament/win";
import { quickPlayHref } from "./quick-play-link";
import "./quick-play.css";

/**
 * The Play page's Quick play panel: the entry picked on each tap and one button that says what the winner earns. It enters the Player's Games once they are
 * read; a failed read offers Try again and never enters.
 */
export function QuickPlayButtonView({
  read,
  entry,
  onEntry,
  onRetry,
  changeHref,
  signedOut = false,
}: {
  read: QuickPlayRead;
  entry: EntrySize;
  onEntry: (e: EntrySize) => void;
  onRetry: () => void;
  changeHref: string | null;
  /** A visitor with no Account also gets free Practice, which needs none. */
  signedOut?: boolean;
}) {
  return (
    <section className="cut cut-frame quick-play" aria-labelledby="quick-play-h">
      <div className="quick-head">
        <h2 id="quick-play-h" className="quick-title">Quick play</h2>
        {changeHref && (
          <Link href={changeHref} className="quick-change">
            Change Games
          </Link>
        )}
      </div>
      <div className="quick-row">
        <EntryPicker value={entry} onChange={onEntry} legend="Quick play entry" />
        {read.status === "failed" ? (
          <div className="quick-failed">
            <div className="status err" role="alert">
              <AlertIcon /> Your Quick play Games couldn’t be loaded.
            </div>
            <Button variant="money" block onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : (
          <Button variant="money" size="lg" block href={read.status === "ready" ? quickPlayHref(read.setting.games, entry) : undefined} disabled={read.status !== "ready"}>
            <span className="quick-label">{`Quick play · ${fmtEntryUsd(entry)}`}</span>
            <span className="quick-sub">win {winTxp(entry).toLocaleString("en-US")} TXP</span>
          </Button>
        )}
      </div>
      {signedOut && <Button block href={practiceHref("block-puzzle")}>{PRACTICE_FREE}</Button>}
    </section>
  );
}

export function QuickPlay() {
  const { read, retry } = useQuickPlaySetting();
  const [entry, setEntry] = useState<EntrySize>(ENTRY_SIZES[0]);
  const me = useMyAccountKey();
  const signedOut = useAccount().auth.status === "signed-out";
  return <QuickPlayButtonView read={read} entry={entry} onEntry={setEntry} onRetry={retry} changeHref={me ? `/account/${me}#quick-play` : null} signedOut={signedOut} />;
}

/** The Account page's Quick play Games. Kept apart from the state so its look can be swapped. */
export function QuickPlaySettingsView({
  games,
  onToggle,
  onSave,
  busy,
  changed,
  error,
}: {
  games: ReadonlySet<GameId>;
  onToggle: (g: GameId) => void;
  onSave: () => void;
  busy: boolean;
  changed: boolean;
  error: string | null;
}) {
  const last = games.size === 1;
  return (
    <>
      <p className="meta">Quick play on the Play page joins an open Match in any of these Games at the entry you pick there. If none is open, it opens one in the Game with the most Players waiting.</p>
      <fieldset className="quick-games">
        <legend className="sr-only">Games Quick play may use</legend>
        {QUICK_PLAY_GAMES.map((g) => {
          const on = games.has(g);
          const locked = last && on;
          return (
            <label key={g} className="quick-game">
              <input type="checkbox" checked={on} disabled={locked} onChange={() => onToggle(g)} />
              <span className="cut cut-card quick-tile" data-state={locked ? "locked" : on ? "on" : "off"}>
                <span className="cut quick-art" aria-hidden="true">
                  <Image src={thumbOf(g)} alt="" fill sizes="40px" />
                </span>
                <span className="quick-name">{GAME_NAMES[g]}</span>
                <span className="cut quick-box" aria-hidden="true">
                  {locked ? <LockIcon /> : on ? <CheckIcon /> : null}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {last && <p className="meta">At least one Game stays on.</p>}
      {error && (
        <div className="status err" role="alert">
          <AlertIcon /> {error}
        </div>
      )}
      <Button block onClick={onSave} disabled={!changed || busy}>
        {busy ? "Saving" : "Save"}
      </Button>
    </>
  );
}

function QuickPlayForm({ setting, save }: { setting: QuickPlaySetting; save: (s: QuickPlaySetting) => Promise<void> }) {
  const [games, setGames] = useState<ReadonlySet<GameId> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = games ?? new Set(setting.games);
  const picked = QUICK_PLAY_GAMES.filter((g) => shown.has(g));
  const changed = picked.join() !== setting.games.join();
  const toggle = (g: GameId) => {
    const next = new Set(shown);
    if (!next.delete(g)) next.add(g);
    if (next.size > 0) setGames(next);
  };
  const onSave = async () => {
    setBusy(true);
    setError(null);
    try {
      await save({ games: picked });
      setGames(null);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };
  return <QuickPlaySettingsView games={shown} onToggle={toggle} onSave={() => void onSave()} busy={busy} changed={changed} error={error} />;
}

/** The section as the read stands: the form only once the Games were read, so a failed read can never be saved over. */
export function QuickPlaySettingsSection({ read, onRetry, save }: { read: QuickPlayRead; onRetry: () => void; save: (s: QuickPlaySetting) => Promise<void> }) {
  return (
    <section id="quick-play" className="cut cut-card quick-settings" aria-labelledby="quick-settings-h" aria-busy={read.status === "loading"}>
      <h2 id="quick-settings-h" className="pa-title">Quick play</h2>
      {read.status === "ready" ? (
        <QuickPlayForm setting={read.setting} save={save} />
      ) : read.status === "failed" ? (
        <div className="status err" role="alert">
          <AlertIcon /> Your Quick play Games couldn’t be loaded.
          <Button size="sm" onClick={onRetry}>Try again</Button>
        </div>
      ) : (
        <p className="meta">Loading your Games…</p>
      )}
    </section>
  );
}

/** Your own Account only. Opened from Play's "Change Games" link, it scrolls into view once it is on the page. */
export function QuickPlaySettings() {
  const { read, retry, save } = useQuickPlaySetting();
  useEffect(() => {
    if (window.location.hash === "#quick-play") document.getElementById("quick-play")?.scrollIntoView({ block: "start" });
  }, [read.status]);
  return <QuickPlaySettingsSection read={read} onRetry={retry} save={save} />;
}
