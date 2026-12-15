import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { quickGamesFromParam } from "@/lib/games";
import { QuickPlayButtonView, QuickPlaySettingsView } from "./QuickPlay";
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
  const view = (setting: { games: string[]; entry: number } | null, changeHref: string | null = "/account/A#quick-play") =>
    renderToStaticMarkup(<QuickPlayButtonView setting={setting as never} changeHref={changeHref} />);

  it("enters with the setting and shows the entry it will use", () => {
    const html = view({ games: ["vanguard", "holdem"], entry: 5 });
    expect(html).toContain('href="/play/queue?entry=5&amp;games=vanguard,holdem"');
    expect(html).toContain("Quick play · $5");
  });

  it("links to the Player's own Account to change it, and not when signed out", () => {
    expect(view({ games: ["holdem"], entry: 1 })).toContain('href="/account/A#quick-play"');
    const out = view({ games: ["holdem"], entry: 1 }, null);
    expect(out).not.toContain("/account/");
    expect(out).toContain("Quick play · $1");
  });

  it("holds the button back while the setting is read", () => {
    const html = view(null);
    expect(html).not.toContain("/play/queue");
    expect(html).toContain("disabled");
  });
});

describe("QuickPlaySettingsView", () => {
  const view = (games: string[], entry = 1, error: string | null = null) =>
    renderToStaticMarkup(
      <QuickPlaySettingsView games={new Set(games as never[])} entry={entry} onToggle={() => {}} onEntry={() => {}} onSave={() => {}} busy={false} changed error={error} />,
    );

  it("lists every head-to-head Game with the chosen ones ticked", () => {
    const html = view(["holdem", "vanguard"]);
    for (const name of ["Vanguard", "Hold", "Trading Duel", "Block Burst"]) expect(html).toContain(name);
    expect(html.match(/checked=""/g)?.length).toBe(3); // two Games and the entry
  });

  it("keeps the last ticked Game from being unticked", () => {
    const html = view(["holdem"]);
    expect(html).toContain('<input type="checkbox" disabled="" checked=""/>');
    expect(html.match(/disabled=""/g)?.length).toBe(1);
    expect(html).toContain("At least one Game stays on");
  });

  it("shows why a save did not go through", () => {
    expect(view(["holdem"], 1, "Sign in to save Quick play.")).toContain("Sign in to save Quick play.");
  });
});
