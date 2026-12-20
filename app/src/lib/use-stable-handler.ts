import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * A function that keeps one identity for the component's life and always calls the latest `fn`, so a memoized
 * child can skip renders while the handler still sees fresh state. Call it from events, never during render.
 */
export function useStableHandler<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
