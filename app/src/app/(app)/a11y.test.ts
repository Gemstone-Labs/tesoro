import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const app = __dirname;
/** Developer screens, and a route that only redirects. */
const UNTITLED = /^(design|play\/match\/layout-check|leaderboard)(\/|$)/;

const pages = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? pages(path) : name === "page.tsx" ? [path] : [];
  });

const titled = (file: string) => existsSync(file) && /export (const metadata\b|async function generateMetadata\b)/.test(readFileSync(file, "utf8"));
const source = (file: string) => readFileSync(join(app, file), "utf8");

describe("app pages for a screen reader", () => {
  const routes = pages(app).filter((p) => !UNTITLED.test(relative(app, p)));

  it.each(routes.map((p) => [relative(app, p), p]))("%s names its own title", (_, page) => {
    // A layout between the page and the app's layout titles it too.
    const layout = join(dirname(page), "layout.tsx");
    expect(titled(page) || (dirname(page) !== app && titled(layout))).toBe(true);
  });

  it("offers a skip link to the main content", () => {
    const shell = source("../../components/shell/AppShell.tsx");
    expect(shell).toContain('href="#main"');
    expect(shell).toContain('<main id="main"');
  });

  it("has one heading on a Game's page and one on Play", () => {
    expect(source("play/[game]/GamePage.tsx").match(/<h1\b/g)).toHaveLength(1);
    expect(source("play/PlayHome.tsx")).toContain('<h1 className="sr-only">Play</h1>');
  });
});
