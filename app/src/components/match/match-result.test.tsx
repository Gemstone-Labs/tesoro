import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
const acct = vi.hoisted(() => ({ snapshot: null as { matches: unknown[]; accountKey: { toBase58(): string } } | null, rows: [] as unknown[] }));
vi.mock("@/lib/account", async (orig) => ({ ...(await orig<typeof import("@/lib/account")>()), useAccount: () => ({ auth: { status: "signed-in", addresses: { solana: "6qPLGMP5pY9KXQ8PVr8V8cjiWNdy3tzfKnf85e5wQmoZ" } }, snapshot: acct.snapshot }) }));
vi.mock("@/lib/friends/useRecordRows", () => ({ useRecordRows: () => (acct.snapshot ? acct.rows : null) }));
const fr = vi.hoisted(() => ({ status: "ready" as string, relation: "none" as string }));
vi.mock("@/lib/friends/FriendsProvider", async (orig) => ({ ...(await orig<typeof import("@/lib/friends/FriendsProvider")>()), useFriends: () => ({ status: fr.status, relation: () => fr.relation, act: async () => ({}) }) }));
import { MatchResult, resultShareText, type MatchResultProps } from "./MatchResult";

const SNAP = { matches: [], accountKey: { toBase58: () => "me" } };
const OPP = "6qPLGMP5pY9KXQ8PVr8V8cjiWNdy3tzfKnf85e5wQmoZ";
// A public $5 win (the spec's worked example): the entry is burned, the winner earns 500 TXP.
const base: MatchResultProps = { game: "block-puzzle", outcome: "won", delta: -5, entry: 5, role: "player", backed: false, playAgainHref: "/play/queue", opponent: OPP, isPrivate: false, txp: 500, matchId: "7" };
const html = (over: Partial<MatchResultProps> = {}) => renderToStaticMarkup(<MatchResult {...base} {...over} />);

describe("the result screen", () => {
  afterEach(() => {
    acct.snapshot = null;
    acct.rows = [];
  });
  it("shows no scores, even when a caller still passes them (founder 2026-10-29)", () => {
    const old = { ...base, scores: ["171", "55"] };
    const h = renderToStaticMarkup(<MatchResult {...old} />);
    expect(h).not.toContain(">Opponent<");
    expect(h).not.toContain(">You<");
    expect(h).not.toContain("171");
  });
  it("says nothing under a loss beyond the result itself", () => {
    expect(html({ outcome: "lost", delta: -5, txp: 0 })).not.toContain("Your entry went to the winner");
  });
  it("a public win: the TXP is the headline, the TXP tile first and the record tile second, and no Fee tile", () => {
    const h = html();
    expect(h).toContain("+500");
    expect(h).toContain(">TXP<");
    expect(h).toContain("+500 TXP");
    expect(h).toContain("prize draw");
    expect(h.indexOf("This Tournament")).toBeLessThan(h.indexOf("vs "));
    expect(h).not.toContain(">Fee<");
    expect(h).not.toContain("Season");
  });
  it("a TXP win the history has not recorded yet still shows 100 TXP per Gema of entry", () => {
    expect(html({ txp: undefined, entry: 10 })).toContain("+1,000 TXP");
  });
  it("a private win: the Gemas taken, no TXP", () => {
    const h = html({ isPrivate: true, delta: 5, txp: 0 });
    expect(h).toContain("Private Match: you took both entries.");
    expect(h).not.toContain("TXP");
  });
  it("a loss shows no TXP tile, only the record", () => {
    const h = html({ outcome: "lost", delta: -5, txp: 0 });
    expect(h).not.toContain("This Tournament");
    expect(h).toContain("vs ");
  });
  describe("record tile", () => {
    const row = (id: string, result: string, opp = OPP, role = "player") => ({ id, role, result, opp });
    it("is blank while the history loads", () => {
      acct.snapshot = null;
      const h = html();
      expect(h).toContain("aria-busy");
      expect(h).toContain("Challenge");
    });
    it("counts this Match when the history does not list it yet, over all games", () => {
      acct.snapshot = SNAP;
      acct.rows = [row("1", "won"), row("2", "won"), row("3", "lost"), row("4", "won", "someone-else")];
      expect(html()).toMatch(/<b>3 – 1<\/b>/);
    });
    it("does not count this Match twice once the history has it", () => {
      acct.snapshot = SNAP;
      acct.rows = [row("7", "won"), row("3", "lost")];
      expect(html()).toMatch(/<b>1 – 1<\/b>/);
    });
    it("shows a loss and mentions draws", () => {
      acct.snapshot = SNAP;
      acct.rows = [row("1", "draw")];
      const h = html({ outcome: "lost", delta: -5, txp: 0 });
      expect(h).toMatch(/0 – 1<small>1 draw<\/small>/);
    });
    it("links to a Challenge for the same Game and entry against the opponent", () => {
      acct.snapshot = SNAP;
      acct.rows = [];
      expect(html()).toContain(`href="/play/challenge?entry=5&amp;opponent=${OPP}"`);
      expect(html({ game: "holdem" })).toContain(`href="/play/challenge?game=holdem&amp;entry=5&amp;opponent=${OPP}"`);
    });
    it("is not shown after a refund, to a Backer, or without a known opponent", () => {
      acct.snapshot = SNAP;
      for (const over of [{ outcome: "refunded" as const, delta: 0 }, { role: "backer" as const }, { opponent: null }]) expect(html(over)).not.toContain("Challenge");
    });
  });
  it("shows no tiles at all after a refund: no TXP, no Fee", () => {
    const h = html({ outcome: "refunded", delta: 0, txp: 0 });
    expect(h).not.toContain("mr-tiles");
    expect(h).not.toContain("TXP");
    expect(h).not.toContain("Challenge");
  });
  it("gives Play again the whole row once the opponent is a Friend, and while the Friends list loads", () => {
    for (const [status, relation] of [["ready", "friend"], ["loading", "none"]]) {
      fr.status = status;
      fr.relation = relation;
      const h = html();
      expect(h).toContain("Play again");
      expect(h).not.toContain("Add friend");
      expect(h).not.toMatch(/>Friends</);
    }
    fr.status = "ready";
    fr.relation = "none";
  });
  it("has exactly Play again and Add friend as actions", () => {
    const h = html();
    expect(h).toContain("Play again");
    expect(h).toContain("Add friend");
    for (const gone of ["Rematch", "Practice free", "Back to games", "Vault", "Losses earn no points", "Entry"]) expect(h).not.toContain(gone);
  });
  it("has no Add friend without a known opponent", () => {
    expect(html({ opponent: null, outcome: "refunded", delta: 0, txp: 0 })).not.toContain("Add friend");
  });
});

describe("Share your win", () => {
  it("a public win shares the TXP it earned; a private win the Gemas it took", () => {
    expect(resultShareText("block-puzzle", 5, -5, 500)).toContain("won 500 TXP");
    expect(resultShareText("block-puzzle", 5, 5, 0)).toContain("won 5 Gemas");
  });
});
