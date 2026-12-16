import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import Risks from "./page";

describe("Risks page", () => {
  it("discloses the entry risk, claim deadline and token exposure", () => {
    const html = renderToStaticMarkup(<Risks />);
    expect(html).toContain("no cash value");
    expect(html).toContain("does not guarantee a prize");
    expect(html).toContain("ID check");
    expect(html).toContain("USDO can lose value");
  });
});
