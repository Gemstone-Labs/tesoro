"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * The clock, read again on every animation frame while `on`, until `until(now)` says nothing more will change.
 * Only the component that calls this re-renders per frame.
 */
export function useFrameNow(on: boolean, clock: () => number = Date.now, until?: (now: number) => boolean): number {
  const [now, setNow] = useState(clock);
  const [wasOn, setWasOn] = useState(on);
  const current = on && !wasOn ? clock() : now;
  if (on !== wasOn) {
    setWasOn(on);
    if (on) setNow(current);
  }
  useEffect(() => {
    if (!on) return;
    let raf = 0;
    const loop = () => {
      const t = clock();
      setNow(t);
      if (!until?.(t)) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [on, clock, until]);
  return current;
}

/**
 * A Player's avatar with the turn ring round it. The ring keeps its own per-frame clock, so it moves without
 * re-rendering the Table, the board or its pieces.
 */
export function TurnRing({ active, running, pinned, left, clock, children }: {
  /** It is this Player's turn: the ring is drawn. */
  active: boolean;
  /** The turn clock is running: read it every frame. */
  running: boolean;
  /** Hold the ring full (the board is still playing what happened). */
  pinned: boolean;
  /** The share of the turn left at time `t`, from 1 (just began) to 0 (up). */
  left: (t: number) => number;
  clock?: () => number;
  children: ReactNode;
}) {
  const now = useFrameNow(active && running, clock);
  const share = left(now);
  return (
    <span className={`vg-ava${active && share < 0.4 ? " low" : ""}`}>
      <svg className="vg-ring" viewBox="0 0 64 64" aria-hidden="true">
        <circle className="vg-ring-track" cx="32" cy="32" r="29" />
        <circle className="vg-ring-arc" cx="32" cy="32" r="29" pathLength={1} strokeDasharray="1" strokeDashoffset={active ? 1 - (pinned ? 1 : share) : 1} />
      </svg>
      {children}
    </span>
  );
}
