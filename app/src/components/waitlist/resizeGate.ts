export function createResizeGate(
  initial: readonly [number, number],
  apply: (width: number, height: number) => void,
  raf = requestAnimationFrame,
  cancel = cancelAnimationFrame,
) {
  let [lastWidth, lastHeight] = initial;
  let [width, height] = initial;
  let frame: number | null = null;

  function unchanged() {
    return Math.round(width) === lastWidth && Math.round(height) === lastHeight;
  }

  function flush() {
    frame = null;
    if (unchanged()) return;
    lastWidth = Math.round(width);
    lastHeight = Math.round(height);
    apply(lastWidth, lastHeight);
  }

  return {
    observe(nextWidth: number, nextHeight: number) {
      width = nextWidth;
      height = nextHeight;
      if (frame === null && !unchanged()) frame = raf(flush);
    },
    dispose() {
      if (frame !== null) cancel(frame);
      frame = null;
    },
  };
}
