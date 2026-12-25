import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BRAND } from "@/lib/brand";
import { gemFor } from "@/lib/waitlist-spot";
import { CARD, SpotCard } from "./SpotCard";

const html = renderToStaticMarkup(<SpotCard gem={gemFor(1)} src="data:," />);

describe("the share card's tagline", () => {
  it("is the brand's", () => {
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain(BRAND.tagline);
  });

  it("fits its column on one line", () => {
    // The tagline and its gap set 14.5 em wide in Barlow Condensed 800 capitals, in a column half the card less its padding and gap.
    const size = Number(html.match(/font-size:(\d+)px;text-transform:uppercase;gap:/)?.[1]);
    expect(size * 14.5).toBeLessThanOrEqual(CARD.width - 2 * 64 - 440 - 64);
  });
});
