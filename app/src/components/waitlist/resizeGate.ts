export function createResizeGate(
  initial: readonly [number, number],
  apply: (width: number, height: number) => void,
  schedule = (callback: () => void, delay: number) => window.setTimeout(callback, delay),
  cancel = (handle: number) => window.clearTimeout(handle),
) {
  let [lastWidth, lastHeight] = initial;
  let first = true;
  let timer: number | null = null;

  function cancelPending() {
    if (timer !== null) cancel(timer);
    timer = null;
  }

  return {
    observe(nextWidth: number, nextHeight: number) {
      const width = Math.round(nextWidth);
      const height = Math.round(nextHeight);
      const immediate = first;
      first = false;
      cancelPending();
      if (width === lastWidth && height === lastHeight) return;

      function flush() {
        timer = null;
        lastWidth = width;
        lastHeight = height;
        apply(width, height);
      }

      if (immediate) flush();
      else timer = schedule(flush, 150);
    },
    dispose: cancelPending,
  };
}
