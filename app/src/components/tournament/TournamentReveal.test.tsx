import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildReveal } from "@/lib/tournament/reveal";
import type { PastPrize } from "@/lib/tournament/view";

vi.mock("@/components/account/Player", () => ({
  PlayerName: ({ account }: { account: string }) => <span>tag:{account}</span>,
  PlayerAvatar: ({ account }: { account: string }) => <i data-avatar={account} />,
}));
const { RevealView } = await import("./TournamentReveal");

const USDO = 1_000_000n;
const prize = (p: Partial<PastPrize> & Pick<PastPrize, "kind" | "index" | "number">): PastPrize => ({ arg: p.index, amount: String(100n * USDO), point: "1", account: "Other", state: "paid", signature: null, ...p });
const recorded = {
  prizes: [
    prize({ kind: "grand", index: 0, number: 0, amount: String(42_500n * USDO), account: "Ana", state: "to-claim" }),
    prize({ kind: "big", index: 0, number: 1, amount: String(4_250n * USDO), account: "Cy", state: "rolled-over" }),
    prize({ kind: "small", index: 0, number: 2, account: "Ana", state: "paid" }),
    prize({ kind: "small", index: 1, number: 3, account: "Ben", state: "paid" }),
    prize({ kind: "small", index: 2, number: 4, account: "Cy", state: "waiting" }),
  ],
};
const ok = { state: "done" as const, lines: [], ok: true };
const render = (check: Parameters<typeof RevealView>[0]["check"], shown: number, me: string | null = null) =>
  renderToStaticMarkup(<RevealView n={7} check={check} me={me} steps={buildReveal(recorded.prizes, me)} shown={shown} onSkip={() => {}} onRetry={() => {}} onClose={() => {}} onGoToPrize={() => {}} />);
/** What a reader sees: the markup's text with the tags taken out. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("Tournament reveal", () => {
  it("starts with the grand prize, its winner's tag and picture, then shows one step at a time", () => {
    const html = render(ok, 1);
    expect(html).toContain("Grand prize");
    expect(html).toContain("tag:Ana");
    expect(html).toContain('data-avatar="Ana"');
    expect(html).toContain("$42,500");
    expect(html).not.toContain("Big prize 1");
    expect(html).toContain("Skip");
    const big = render(ok, 2);
    expect(big).toContain("Big prize 1");
    expect(big).not.toContain("$42,500");
  });

  it("gives the small prizes their own screen before the end", () => {
    const html = text(render(ok, 3));
    expect(html).toContain("3 prizes of $100");
    expect(html).not.toContain("Big prize 1");
    expect(html).toContain("Skip");
  });

  it("shows small prizes as a count and size, and tells a rolled-over big prize from a paid one", () => {
    const html = render(ok, 4);
    expect(html).toContain("Big prize 1");
    expect(html).toContain("Rolled into the next Tournament");
    expect(text(html)).toContain("3 prizes of $100");
    expect(text(html)).toContain("2 paid · 1 being paid");
    expect(html).not.toContain("Skip");
  });

  it("gives the viewer a You won moment at the end, first on the screen, and none before it", () => {
    const end = text(render(ok, 4, "Ana"));
    expect(end).toContain("You won 2 prizes: $42,600");
    expect(end).toContain("Go to my prize");
    expect(end.indexOf("You won")).toBeLessThan(end.indexOf("Grand prize"));
    expect(text(render(ok, 3, "Ana"))).not.toContain("You won 2 prizes");
    expect(render(ok, 4, "Zed")).not.toContain("You won");
    expect(render(ok, 4, "Zed")).not.toContain("Go to my prize");
  });

  it("shows nothing of the draw until the check passes, and says so when it fails", () => {
    const running = render({ state: "running", lines: [] }, 3);
    expect(running).toContain("Checking the draw");
    expect(running).not.toContain("$42,500");
    const failed = render({ state: "failed", lines: [], error: "The records couldn’t be read." }, 3);
    expect(failed).toContain("The reveal isn’t available.");
    expect(failed).not.toContain("$42,500");
    const mismatch = render({ state: "done", lines: [], ok: false }, 3);
    expect(mismatch).toContain("isn’t available");
    expect(mismatch).not.toContain("$42,500");
  });
});
