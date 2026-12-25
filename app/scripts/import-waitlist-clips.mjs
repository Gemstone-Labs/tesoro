// Cuts the waitlist's background wall out of the "How to play" recordings already in public/art/how-to-play (real Practice
// play of the five live Games): square, 400 px, silent, slightly muted, as MP4 (H.264) + WebP poster in public/art/waitlist.
// Each cut skips the guide's own labels. Re-run `node scripts/import-waitlist-clips.mjs` after re-recording the guide or
// editing CLIPS (ONLY=clip-5,clip-7 for a few), and keep CLIP_GAMES in src/components/waitlist/clips.ts in step.
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** clip-2 onwards, in order (clip-1 is an earlier Block Burst recording, kept as it is): the recording, the square cut out of it (side, x, y) and the seconds kept. */
const CLIPS = [
  { from: "holdem/4-phone", crop: [480, 0, 0], start: 0, seconds: 8 },
  { from: "trading-duel/5-phone", crop: [480, 0, 120], start: 2.5, seconds: 8 },
  { from: "vanguard/2-phone", crop: [480, 0, 0], start: 5.9, seconds: 2.6 },
  { from: "railcar/2-phone", crop: [720, 0, 90], start: 2.3, seconds: 7.2 },
  { from: "block-puzzle/2-phone", crop: [480, 0, 0], start: 1.8, seconds: 3.5 },
  { from: "holdem/1-phone", crop: [480, 0, 0], start: 0, seconds: 4.7 },
  { from: "trading-duel/4-phone", crop: [480, 0, 0], start: 5, seconds: 5.8 },
  { from: "vanguard/5-phone", crop: [480, 0, 0], start: 4.4, seconds: 3 },
  { from: "railcar/2-desktop", crop: [720, 280, 80], start: 4, seconds: 7 },
];

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../public/art/how-to-play");
const OUT = resolve(here, "../public/art/waitlist");
const SIZE = 400;
const FPS = 24;
// Per file: tiles show at 120-300 px, so small and soft is fine. The wall plays 6 (phone) to 10 (wide) of them.
const LIMIT = 110_000;

mkdirSync(OUT, { recursive: true });
const only = process.env.ONLY?.split(",");
const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: ["ignore", "inherit", "inherit"] });
const size = (p) => statSync(p).size;

let total = 0;
for (const [i, { from, crop: [side, x, y], start, seconds }] of CLIPS.entries()) {
  const out = `clip-${i + 2}`;
  if (only && !only.includes(out)) continue;
  const input = resolve(SRC, `${from}.mp4`);
  const base = resolve(OUT, out);
  const vf = [`crop=${side}:${side}:${x}:${y}`, `scale=${SIZE}:${SIZE}:flags=lanczos`, `fps=${FPS}`, "eq=brightness=-0.02:saturation=0.92", "format=yuv420p"].join(",");
  let crf;
  for (crf of [23, 26, 29, 32, 35, 38]) {
    ff("-ss", String(start), "-t", String(seconds), "-i", input, "-an", "-vf", vf, "-c:v", "libx264", "-crf", String(crf), "-preset", "slow", "-profile:v", "main", "-movflags", "+faststart", `${base}.mp4`);
    if (size(`${base}.mp4`) <= LIMIT) break;
  }
  ff("-ss", String(start + seconds / 2), "-i", input, "-frames:v", "1", "-vf", vf, "-c:v", "libwebp", "-quality", "70", `${base}.webp`);
  total += size(`${base}.mp4`) + size(`${base}.webp`);
  console.log(`${out}  ${from}  mp4 ${(size(`${base}.mp4`) / 1024).toFixed(0)} KB (crf ${crf})  poster ${(size(`${base}.webp`) / 1024).toFixed(0)} KB`);
}
console.log(`total ${(total / 1024 / 1024).toFixed(2)} MB`);
