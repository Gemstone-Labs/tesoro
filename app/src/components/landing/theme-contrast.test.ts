import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(__dirname, "..", "..");
/** Every stylesheet a marketing page loads that sets theme colours. */
const SHEETS = [
  "app/globals.css",
  "components/landing/landing.css",
  "components/landing/games.css",
  "components/landing/money.css",
  "components/waitlist/waitlist.css",
  "components/waitlist/pack.css",
];

type Block = { where: string; selector: string; tokens: Map<string, string> };

const blocks: Block[] = SHEETS.flatMap((file) => {
  const css = readFileSync(join(src, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\("[^"]*"\)/g, "url()");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    where: file,
    selector: selector.trim(),
    tokens: new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map((m) => [m[1], m[2].trim()])),
  }));
});

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// The unscrolled nav restates --fg for the dark theme only, where it inherits the dark fills.
const scopes = blocks.filter((b) => /^#[0-9a-f]{6}$/i.test(b.tokens.get("--fg") ?? "") && !b.selector.includes(':not([data-theme="light"])'));

const LIGHT_ROOT = ':root[data-theme="light"]';
const lightRoot = scopes.find((b) => b.where === "components/landing/landing.css" && b.selector === LIGHT_ROOT)!;

describe("neutral buttons stay readable wherever the text colour changes", () => {
  it("finds the light theme among the scopes", () => {
    expect(lightRoot).toBeDefined();
  });

  // .btn.neutral is var(--fg) on var(--surface), var(--surface-2) on hover.
  it.each(scopes.map((b) => [`${b.where} ${b.selector}`, b] as const))("%s", (_, block) => {
    const fg = block.tokens.get("--fg")!;
    for (const token of ["--surface", "--surface-2"]) {
      // A rule under the light root inherits its fills; a surface that is one colour in both themes has to set its own.
      const value = block.tokens.get(token) ?? (block.selector.startsWith(LIGHT_ROOT) ? lightRoot.tokens.get(token) : undefined);
      const stops = value?.match(/#[0-9a-f]{6}/gi) ?? [];
      expect(stops, `${token} is not set beside --fg, so a neutral button inherits a fill made for the other text colour`).not.toEqual([]);
      for (const stop of stops) expect(contrast(fg, stop), `${fg} on ${token} ${stop}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
