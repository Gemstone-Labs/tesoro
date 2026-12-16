import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ path: "/play", readFailed: false, requestDeposit: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => state.path }));
vi.mock("@/lib/account", () => ({
  useAccount: () => ({ gemas: { total: 5000, owned: 5166 }, auth: { status: "signed-in", openSignIn: () => {} }, readFailed: state.readFailed, ready: true, error: null }),
}));
vi.mock("@/lib/deposit/bus", () => ({ requestDeposit: state.requestDeposit }));
vi.mock("./PoolChest", () => ({ PoolChest: () => null }));
vi.mock("./AccountMenu", () => ({ AccountMenu: () => null }));
vi.mock("./Sidebar", () => ({ Wordmark: () => null }));
const { TopBar } = await import("./TopBar");

describe("the Gemas pill", () => {
  beforeEach(() => { state.path = "/play"; state.readFailed = false; });

  it("shows the Player's Gemas", () => {
    expect(renderToStaticMarkup(<TopBar onMenu={() => {}} />)).toContain("5,166");
  });

  it("hides retained Gemas after a failed refresh", () => {
    state.readFailed = true;
    expect(renderToStaticMarkup(<TopBar onMenu={() => {}} />)).not.toContain("5,166");
  });

  it.each(["/play", "/wallet"])("is a button that opens Buy Gemas, never a link to the Wallet (on %s)", (path) => {
    state.path = path;
    const html = renderToStaticMarkup(<TopBar onMenu={() => {}} />);
    const pill = html.match(/<(\w+)[^>]*gpill[^>]*>/)?.[0] ?? "";
    expect(pill).toMatch(/^<button/);
    expect(pill).not.toContain("href");
    expect(pill).toContain('aria-label="Your Gemas, buy Gemas"');
    expect(html).not.toContain("/wallet");
  });
});
