import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const current = { n: 7, stage: "running", start: 0, end: 10, sealFrom: 0, reviewUntil: 0, claimUntil: 0, totalTxp: "10000000", pool: "170000000000", rollover: "0", promised: "170000000000", carried: "0", plan: { grand: "0", bigEach: "0", bigCount: 0, smallPrize: "0", smallCount: 0, remainder: "0" }, maxPayoutPerTxp: "19000" };
const state = vi.hoisted(() => ({ data: undefined as unknown, error: false, me: false }));
vi.mock("@/lib/tournament/useTournament", () => ({ useTournament: () => ({ data: state.data ?? null, error: state.error, retry: () => {} }) }));
vi.mock("@/lib/account", () => ({
  useAccount: () => (state.me ? { auth: { status: "signed-in", addresses: {} }, wallet: { tournament: { n: 7n }, txp: 1_500n } } : { auth: { status: "signed-out" }, wallet: null }),
}));
const { PoolChest, Chest } = await import("./PoolChest");

describe("PoolChest", () => {
  beforeEach(() => {
    state.data = { now: 0, setUp: true, current, past: [] };
    state.error = false;
    state.me = false;
  });

  it("shows this Tournament's prizes in the top bar and links to the Tournament page", () => {
    const html = renderToStaticMarkup(<PoolChest />);
    expect(html).toContain("pool-chest-cut.webp");
    expect(html).toContain('href="/tournament"');
    expect(html).toContain('aria-label="Prizes this Tournament: $170,000.');
    expect(html).toContain("Prizes · Tournament 7");
    expect(html).not.toContain("TXP</small>");
  });

  it("says Prizes instead of $0 while the money waits for a first win, and keeps $0 when there is none", () => {
    state.data = { now: 0, setUp: true, current: { ...current, totalTxp: "0", pool: "0", rollover: "474812500", promised: "0" }, past: [] };
    const html = renderToStaticMarkup(<PoolChest />);
    expect(html).toContain("<b>Prizes</b>");
    expect(html).toContain("<span>Tournament 7</span>");
    expect(html).toContain('aria-label="Prizes this Tournament: $474.81 waiting in the Pool.');
    expect(html).not.toContain(">$0<");
    state.data = { now: 0, setUp: true, current: { ...current, totalTxp: "0", pool: "0", promised: "0" }, past: [] };
    expect(renderToStaticMarkup(<PoolChest />)).toContain('aria-label="Prizes this Tournament: $0.');
  });

  it("adds your TXP when signed in", () => {
    state.me = true;
    const html = renderToStaticMarkup(<PoolChest />);
    expect(html).toContain("You have 1,500 TXP.");
    expect(html).toContain("<small>TXP</small>");
  });

  it("keeps the loading skeleton and hides the plate with no Tournament or no data", () => {
    state.data = null;
    expect(renderToStaticMarkup(<PoolChest />)).toContain('class="cut cut-card pchest skel"');
    state.error = true;
    expect(renderToStaticMarkup(<PoolChest />)).toBe("");
    state.data = { now: 0, setUp: true, current: null, past: [] };
    expect(renderToStaticMarkup(<PoolChest />)).toBe("");
  });

  it("hides old prizes on a failed refresh", () => {
    state.error = true;
    expect(renderToStaticMarkup(<PoolChest />)).toBe("");
  });

  it("keeps the standalone SVG Chest export", () => {
    expect(renderToStaticMarkup(<Chest pop={1} />)).toContain('class="chest-lid pop"');
  });
});
