// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useEnsureWallet } from "./ensure-wallet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(want: boolean, create: () => Promise<unknown>) {
  const seen: { retry: (() => void) | null } = { retry: null };
  function Probe({ want }: { want: boolean }) {
    seen.retry = useEnsureWallet(want, create);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = async (w: boolean) => act(async () => root.render(<Probe want={w} />));
  return { seen, render: async () => render(want), rerender: render, unmount: () => act(() => root.unmount()) };
}

it("creates the wallet once, and offers nothing to retry when it works", async () => {
  const create = vi.fn(async () => ({}));
  const m = mount(true, create);
  await m.render();
  await m.render();
  expect(create).toHaveBeenCalledTimes(1);
  expect(m.seen.retry).toBeNull();
  await m.unmount();
});

it("a failed creation offers retry (not endless loading); retry tries again and clears it once it works", async () => {
  const create = vi.fn().mockRejectedValueOnce(new Error("Privy said no")).mockResolvedValue({});
  const m = mount(true, create);
  await m.render();
  expect(m.seen.retry).toBeTypeOf("function");
  await act(async () => m.seen.retry!());
  expect(create).toHaveBeenCalledTimes(2);
  expect(m.seen.retry).toBeNull();
  await m.unmount();
});

it("asks nothing when the wallet already exists", async () => {
  const create = vi.fn(async () => ({}));
  const m = mount(false, create);
  await m.render();
  expect(create).not.toHaveBeenCalled();
  expect(m.seen.retry).toBeNull();
  await m.unmount();
});
