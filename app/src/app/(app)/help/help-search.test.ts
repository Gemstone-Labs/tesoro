import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The box once borrowed the top bar's search styles and lost its look when the top bar dropped its search.
describe("Help's search box", () => {
  const css = readFileSync(join(__dirname, "help.css"), "utf8");
  const source = readFileSync(join(__dirname, "HelpSearch.tsx"), "utf8");

  it("styles its frame, icon, input and clear button in Help's own stylesheet", () => {
    for (const rule of [".help-search {", ".help-search > svg {", ".help-search input {", ".search-clear {"]) expect(css).toContain(rule);
  });

  it("leans on no shared search class", () => {
    expect(source).not.toMatch(/className="[^"]*(?<![\w-])search(?![\w-])/);
  });
});
