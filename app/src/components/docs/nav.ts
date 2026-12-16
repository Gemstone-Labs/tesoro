import { BRAND } from "@/lib/brand";
import { RAILCAR_SHOWN } from "@/lib/games";
export type DocPage = {
  href: string;
  title: string;
  /** One line shown under the title and in search results. */
  summary: string;
  /** Extra words search should match. */
  keywords?: string;
};

export type DocGroup = { id: "players" | "developers"; label: string; pages: DocPage[] };

/** The Docs tree: drives the sidebar, previous/next links and search. Player pages first, then Developers. */
export const DOC_GROUPS: DocGroup[] = [
  {
    id: "players",
    label: `Playing on ${BRAND.name}`,
    pages: [
      { href: "/docs", title: "Overview", summary: "Buy Gemas, play a Match and follow the prize draw." },
      { href: "/docs/how-it-works", title: "How Tesoro works", summary: "Follow Ana and Ben from a purchase to the draw." },
      { href: "/docs/accounts", title: "Accounts and sign-in", summary: "Sign in with email or a Solana wallet." },
      { href: "/docs/gemas", title: "Gemas and USDO", summary: "What you can play with and what you can cash out." },
      { href: "/docs/matches", title: "Games and Matches", summary: "Block Burst, Hold'em and Trading Duel, entries, Queue, Challenge.", keywords: "queue challenge pot entry draw refund chips" },
      ...(RAILCAR_SHOWN ? [{ href: "/docs/railcar", title: "Railcar", summary: "Rulebook for the many-Player ride game: crash odds, Tells, refunds and payouts.", keywords: "railcar ride crash point tell brake jump impact boarding early-jump refund" }] : []),
      { href: "/docs/tournament", title: "Tournament", summary: "How TXP gives you a chance at each prize." },
      { href: "/docs/fees", title: "Fees", summary: "See what a purchase adds to the Pool and what a cash-out pays." },
      { href: "/docs/fairness", title: "Fairness and privacy", summary: "How hidden information stays hidden and results stay honest.", keywords: "random hidden private verify cheat" },
      { href: "/docs/risks", title: "Risks and limits", summary: "What you spend, what you can lose and who you rely on." },
    ],
  },
  {
    id: "developers",
    label: "Developers",
    pages: [
      { href: "/docs/developers", title: "Architecture", summary: "How the Solana programs and game servers work together." },
      { href: "/docs/developers/programs", title: "Programs and addresses", summary: "Check the Solana program IDs before interacting with Tesoro." },
      { href: "/docs/developers/settlement", title: "How settlement works", summary: "From one signed entry to a verifiable draw." },
      { href: "/docs/developers/rollups", title: "Private Ephemeral Rollups", summary: "Hidden state with MagicBlock: delegation, permissions, randomness.", keywords: "magicblock per tee tdx vrf delegate permission seed deck" },
      { href: "/docs/developers/list", title: "List your Game", summary: "Apply for free, get accepted, then $500 a year to be listed.", keywords: "studio listing apply sponsored upgrade approve" },
    ],
  },
];

export const ALL_PAGES: DocPage[] = DOC_GROUPS.flatMap((g) => g.pages);

export function pageIndex(href: string): number {
  return ALL_PAGES.findIndex((p) => p.href === href);
}

export function neighbours(href: string): { prev: DocPage | null; next: DocPage | null } {
  const i = pageIndex(href);
  return { prev: i > 0 ? ALL_PAGES[i - 1] : null, next: i >= 0 && i < ALL_PAGES.length - 1 ? ALL_PAGES[i + 1] : null };
}

export function groupOf(href: string): DocGroup | undefined {
  return DOC_GROUPS.find((g) => g.pages.some((p) => p.href === href));
}
