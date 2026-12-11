import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EntryPicker } from "./inputs";

describe("EntryPicker", () => {
  it("names each entry in words a screen reader reads apart: dollars, then Gemas", () => {
    const html = renderToStaticMarkup(<EntryPicker value={5} onChange={() => undefined} />);
    expect(html).toContain('aria-label="$1, 1 Gema"');
    expect(html).toContain('aria-label="$5, 5 Gemas"');
    expect(html).toContain('aria-label="$10, 10 Gemas"');
  });
});
