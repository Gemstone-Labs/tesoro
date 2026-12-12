import { HIDDEN_GAMES } from "@/lib/games";
import { GAME_NAMES } from "@/lib/mock/data";

export type Change = { date: string; iso: string; title: string; body: string; href?: string };

/** What changed recently, in Player words. Dated from the merges on main; newest first. */
const ALL_CHANGES: Change[] = [
  { date: "21 Oct", iso: "2026-10-21", title: "Vanguard turns are 10 seconds", body: "You now get 10 seconds for each move, each step of a Two-Step Turn included.", href: "/docs/matches#vanguard" },
  { date: "19 Oct", iso: "2026-10-19", title: "Vanguard", body: "The fourth Game: blitz Stratego on a 10x10 desert board. Hidden ranks, 5 seconds a move, capture the enemy Supply Truck to win. Play now, Practice free or Challenge a friend.", href: "/docs/matches#vanguard" },
  { date: "19 Oct", iso: "2026-10-19", title: "Buckshot Hold'em", body: "Heads-up Hold'em has a new name. Same Game, same rules.", href: "/docs/matches#holdem" },
  { date: "16 Oct", iso: "2026-10-16", title: "Rematch and share your win", body: "After a Match, tap Rematch for a ready Challenge to the same Player, or share your win as a card on X.", href: "/docs/matches" },
  { date: "16 Oct", iso: "2026-10-16", title: "Delayed Matches say when they refund", body: "If a Match gets stuck, it shows Delayed and the time it refunds by.", href: "/docs/matches" },
  { date: "16 Oct", iso: "2026-10-16", title: "Terms and Privacy", body: "Our Terms of Service and Privacy Policy are now in the app.", href: "/terms" },
  { date: "10 Oct", iso: "2026-10-10", title: "New logo, plainer words, and these Docs", body: "A facet T mark, copy with no plumbing in it, and a reading guide for players and developers.", href: "/docs/how-it-works" },
  { date: "2 Oct", iso: "2026-10-02", title: "Account pages and Match spectating", body: "Open any Player's Account to see what they played, and watch any Match you are not in.", href: "/docs/accounts#public-page" },
];

/** Entries that name a hidden Game are left out. */
export const CHANGES: Change[] = ALL_CHANGES.filter((c) => ![...HIDDEN_GAMES].some((g) => `${c.title} ${c.body}`.includes(GAME_NAMES[g])));
