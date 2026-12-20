// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { chainState, freshGame } from "./fixture";
import { GetReady } from "./VanguardTable";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("ends once when mounted after the opening grace and Go", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const seen = Date.now() - 20_000;
  const game = freshGame(7, seen);
  const { battle } = chainState(game, game, []);
  const end = vi.fn();
  try {
    for (let i = 0; i < 2; i++) {
      act(() => root.render(<StrictMode><GetReady battle={battle} turnSeenAt={seen} onEnd={() => end()} /></StrictMode>));
    }
    expect(host.childElementCount).toBe(0);
    expect(end).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }
});
