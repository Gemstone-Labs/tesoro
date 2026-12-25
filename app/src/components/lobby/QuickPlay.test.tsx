import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { quickGamesFromParam } from "@/lib/games";
import type { QuickPlayRead } from "@/lib/quick-play-store";
import { QuickPlayButtonView, QuickPlaySettingsSection, QuickPlaySettingsView } from "./QuickPlay";
import { quickPlayHref } from "./quick-play-link";

describe("Quick play link", () => {
  it("lists the chosen Games in the fixed order whatever order they were ticked in", () => {
    expect(quickPlayHref(["block-puzzle", "holdem"], 500)).toBe("/play/queue?entry=500&games=holdem,block-puzzle");
  });

  it("round-trips through the Queue page's parser and drops names that are not head-to-head Games", () => {
    expect(quickGamesFromParam("block-puzzle,railcar,vanguard,nope")).toEqual(["vanguard", "block-puzzle"]);
    expect(quickGamesFromParam(undefined)).toEqual([]);
  });
});

describe("QuickPlayButtonView", () => {
  const view = (read: QuickPlayRead, entry = 1, changeHref: string | null = "/account/A#quick-play") =>
    renderToStaticMarkup(<QuickPlayButtonView read={read} entry={entry} onEntry={() => {}} onRetry={() => {}} changeHref={changeHref} />);
  const ready = (games: string[]): QuickPlayRead => ({ status: "ready", setting: { games: games as never[] } });

  it("enters the Player's Games at the entry picked beside the button", () => {
    const html = view(ready(["vanguard", "holdem"]), 5);
    expect(html).toContain('href="/play/queue?entry=5&amp;games=vanguard,holdem"');
    expect(html).toContain("Quick play · $5");
    expect(html).toContain("Quick play entry");
  });

  it("links to the Player's own Account to change the Games, and not when signed out", () => {
    expect(view(ready(["holdem"]))).toContain('href="/account/A#quick-play"');
    const out = view(ready(["holdem"]), 1, null);
    expect(out).not.toContain("/account/");
    expect(out).toContain("Quick play · $1");
  });

  it("is one panel headed Quick play, its button saying what the winner earns at the picked entry", () => {
    const html = view(ready(["holdem"]), 5);
    expect(html).toMatch(/<section[^>]*class="[^"]*quick-play[^"]*"[^>]*aria-labelledby="quick-play-h"/);
    expect(html).toMatch(/<h2 id="quick-play-h"[^>]*>Quick play<\/h2>/);
    expect(html).toContain("a win = 500 chances at every prize");
  });

  it("offers free Practice to a visitor with no Account, and only to them", () => {
    const signedOut = renderToStaticMarkup(<QuickPlayButtonView read={ready(["holdem"])} entry={1} onEntry={() => {}} onRetry={() => {}} changeHref={null} signedOut />);
    expect(signedOut).toMatch(/<a[^>]*class="[^"]*neutral[^"]*"[^>]*href="\/play\/practice"[^>]*>Practice free · no account<\/a>/);
    expect(view(ready(["holdem"]))).not.toContain("Practice free");
  });

  it("holds the button back while the Games are read", () => {
    const html = view({ status: "loading" });
    expect(html).not.toContain("/play/queue");
    expect(html).toContain("disabled");
  });

  it("never enters when the read failed: it offers Try again instead", () => {
    const html = view({ status: "failed", error: "That didn’t go through. Try again in a moment." });
    expect(html).not.toContain("/play/queue");
    expect(html).toContain("Try again");
  });
});

describe("QuickPlaySettingsView", () => {
  const view = (games: string[], error: string | null = null) =>
    renderToStaticMarkup(<QuickPlaySettingsView games={new Set(games as never[])} onToggle={() => {}} onSave={() => {}} busy={false} changed error={error} />);

  it("lists every head-to-head Game with the chosen ones ticked, and no entry", () => {
    const html = view(["holdem", "vanguard"]);
    for (const name of ["Vanguard", "Hold", "Trading Duel", "Block Burst"]) expect(html).toContain(name);
    expect(html.match(/checked=""/g)?.length).toBe(2);
    expect(html).not.toContain(`type="radio"`);
  });

  it("keeps the last ticked Game from being unticked", () => {
    const html = view(["holdem"]);
    expect(html).toContain('<input type="checkbox" disabled="" checked=""/>');
    expect(html.match(/disabled=""/g)?.length).toBe(1);
    expect(html).toContain("At least one Game stays on");
  });

  it("shows each Game as a tile with its art, a tick on the chosen ones and a lock on the last one", () => {
    const tiles = (html: string) => html.split('class="quick-game"').slice(1);
    const all = tiles(view(["holdem", "vanguard"]));
    expect(all).toHaveLength(4);
    for (const t of all) expect(t).toMatch(/<img[^>]+tile/);
    expect(all.filter((t) => t.includes('data-state="on"'))).toHaveLength(2);
    expect(all.filter((t) => t.includes('data-state="off"'))).toHaveLength(2);
    const locked = tiles(view(["holdem"]));
    expect(locked.filter((t) => t.includes('data-state="locked"'))).toHaveLength(1);
    expect(locked.find((t) => t.includes('data-state="locked"'))).toContain("Hold");
  });

  it("shows why a save did not go through", () => {
    expect(view(["holdem"], "Sign in to save Quick play.")).toContain("Sign in to save Quick play.");
  });
});

describe("QuickPlaySettingsSection", () => {
  const section = (read: QuickPlayRead) => renderToStaticMarkup(<QuickPlaySettingsSection read={read} onRetry={() => {}} save={async () => {}} />);

  it("shows the read error with Try again and no Save, so the saved Games cannot be overwritten with the default", () => {
    const html = section({ status: "failed", error: "That didn’t go through. Try again in a moment." });
    expect(html).toContain('id="quick-play"');
    expect(html).toContain("Try again");
    expect(html).not.toContain(">Save<");
    expect(html).not.toContain('type="checkbox"');
  });

  it("keeps its place while the Games are read, so a link to #quick-play has somewhere to land", () => {
    const html = section({ status: "loading" });
    expect(html).toContain('id="quick-play"');
    expect(html).not.toContain(">Save<");
  });

  it("shows the saved Games once read", () => {
    expect(section({ status: "ready", setting: { games: ["holdem"] } })).toContain(">Save<");
  });
});
