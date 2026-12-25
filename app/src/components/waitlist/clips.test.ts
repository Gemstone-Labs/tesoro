import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GAME_IDS } from "@/lib/chain/games";
import { CLIP_GAMES, CLIP_IDS } from "./clips";

describe("the wall's clips", () => {
  it("show every Game Tesoro has and no other", () => {
    expect(new Set(CLIP_GAMES)).toEqual(new Set([...Object.keys(GAME_IDS), "railcar"]));
  });

  it("are exactly the files served, so no clip of another game stays reachable", () => {
    const files = readdirSync(join(process.cwd(), "public/art/waitlist")).filter((f) => f.startsWith("clip-"));
    expect(files.sort()).toEqual(CLIP_IDS.flatMap((id) => [`clip-${id}.mp4`, `clip-${id}.webp`]).sort());
  });
});
