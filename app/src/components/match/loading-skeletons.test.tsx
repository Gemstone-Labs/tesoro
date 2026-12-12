import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MatchBannerSkeleton, ResultFilterSkeleton } from "./MatchBanner";

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

describe("Matches loading skeleton", () => {
  const html = renderToStaticMarkup(<MatchBannerSkeleton count={3} label="Loading" />);
  it("uses the real banner's blocks: word column, two seats, chip", () => {
    expect(count(html, /class="cut cut-card mb skel"/g)).toBe(3);
    for (const cls of ["mb-word", "mb-kick", "mb-face", "mb-vs", "mb-fig", "mb-plate", "mb-av-wrap"]) expect(html).toContain(cls);
    expect(count(html, /class="mb-seat"/g)).toBe(6);
  });
  it("shows three result chips in the real chip row", () => {
    const chips = renderToStaticMarkup(<ResultFilterSkeleton />);
    expect(chips).toContain("mh-results");
    expect(count(chips, /mh-result skel-chip/g)).toBe(3);
  });
});
