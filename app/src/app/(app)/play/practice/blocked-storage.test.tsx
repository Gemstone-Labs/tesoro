// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/games", async (real) => ({ ...(await real<object>()), RAILCAR_SHOWN: true }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => "/play/practice", useSearchParams: () => new URLSearchParams() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
let refusals: number;
const errors: unknown[] = [];
const kept = { localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"), sessionStorage: Object.getOwnPropertyDescriptor(globalThis, "sessionStorage") };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  refusals = 0;
  errors.length = 0;
  // As a browser with site data turned off: even naming the storage throws.
  for (const name of ["localStorage", "sessionStorage"] as const)
    Object.defineProperty(globalThis, name, { configurable: true, get: () => (refusals++, (() => { throw new DOMException("The operation is insecure.", "SecurityError"); })()) });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host, { onUncaughtError: (e) => errors.push(e) });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  for (const name of ["localStorage", "sessionStorage"] as const) {
    const was = kept[name];
    if (was) Object.defineProperty(globalThis, name, was);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Practice in a browser that blocks site data", () => {
  it.each(["block-puzzle", "holdem", "trading-duel", "vanguard", "railcar"])("%s opens and runs", async (game) => {
    const { default: Practice } = await import("./page");
    const page = await Practice({ params: Promise.resolve({}), searchParams: Promise.resolve({ game }) } as never);
    await act(async () => root.render(page));
    const before = host.innerHTML;
    // The first-visit guide covers the Game: close it as a Player does.
    for (const b of document.querySelectorAll("button")) if (/got it|start|practice|close|play/i.test(`${b.textContent} ${b.getAttribute("aria-label")}`)) { await act(async () => b.click()); break; }
    for (let i = 0; i < 20; i++) await act(async () => void (await vi.advanceTimersByTimeAsync(250)));
    expect(errors).toEqual([]);
    expect(refusals).toBeGreaterThan(0);
    expect(host.querySelector(`[data-game="${game}"] button`)).not.toBeNull();
    expect(host.innerHTML).not.toBe(before);
  });
});
