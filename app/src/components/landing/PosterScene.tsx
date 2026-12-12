"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import type { Theme } from "./theme";

const GemCanvas = dynamic(() => import("./gem/GemCanvas"), { ssr: false });

export type PosterKind = "gem";

/** Sizes of each poster in CSS px (the capture is at device scale 1). */
export const POSTER_SIZE: Record<PosterKind, [number, number]> = {
  gem: [960, 1200],
};

export function PosterScene({ kind, theme }: { kind: PosterKind; theme: Theme }) {
  const [ready, setReady] = useState(false);
  const [w, h] = POSTER_SIZE[kind];
  return (
    <div id="poster" data-ready={ready} style={{ width: w, height: h, background: "transparent" }}>
        <GemCanvas active still theme={theme} onReady={() => setReady(true)} />
    </div>
  );
}
