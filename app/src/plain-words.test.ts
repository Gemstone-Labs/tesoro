import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Players read plain money words (CONTEXT.md, founder 2026-10-19); code and on-chain names keep the old ones.
 * This test reads every source file and fails when text a Player can see uses an old word.
 */
const OLD_WORDS: [RegExp, string][] = [
  [/\b(?:Advances?|Locks?|Seasons?|Tickets?|Redeem|Instant Redeem|Backings?|Leaderboard)\b|never wager your deposit/i, "buy Gemas, play for TXP or Gemas, cash out USDO"],
  [/\b(?:HyperEVM|LayerZero|staking|yield)\b/i, "Solana and USDC"],
  [/\badd-me links?\b/i, "Friend link / Friend links"],
  [/\bOpen (a|an|your) Position\b/, "Get Gemas"],
  [/\bPositions?\b/, "Lock / Locks"],
  [/\bPrincipal\b/, "Locked amount, or \"your SOL\" / \"what you lock\""],
  [/\bDebt\b/, "Left to pay back (\"Paid back\" at zero)"],
  [/\bHorizon\b/, "Length"],
  [/\bAccrued Yield\b/i, "Earned"],
  [/\bsimSOL\b/, "test SOL"],
];

/** Text that keeps an old word on purpose, as `path: exact text`. Say why. */
const ALLOW: { file: string; text: string; why: string }[] = [
  { file: "lib/chain/demo-client.ts", text: "/api/demo-advance", why: "demo route path" },
  { file: "games/trading-duel/GridScreen.tsx", text: "tg-strip-lock", why: "CSS class" },
  ...["components/friends/FriendLinkCard.tsx", "lib/chain/invite-client.ts", "server/friends/routes.ts", "server/invite/redeem.ts"].map(file => ({ file, text: "redeem", why: "signed invite action" })),
  { file: "lib/chain/invite-client.ts", text: "/api/invite/redeem", why: "invite route path" },
  { file: "components/match/MatchSpectate.tsx", text: "Positions", why: "Trading Duel trade positions, not a Lock" },
];

const ROOT = join(__dirname);
const SKIP_DIRS = ["lib/chain/idl"];


function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return SKIP_DIRS.includes(relative(ROOT, p)) ? [] : files(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.(test|spec|stories)\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts") ? [p] : [];
  });
}

/** Strings that are code, not copy: imports, object keys, type positions, logs and lookups by name. */
function isCode(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isTypeNode(n) || ts.isLiteralTypeNode(n)) return true;
    if (ts.isPropertyAssignment(n) && n.name === node) return true;
    if (ts.isElementAccessExpression(n) && n.argumentExpression === node) return true;
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(n.operatorToken.kind)) return true;
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText();
      if (/^(console\.\w+|log\.\w+|logger\.\w+|require|s|Buffer\.from|new TextEncoder\(\)\.encode)$/.test(callee)) return true;
    }
    if (ts.isJsxElement(n) && n.openingElement.tagName.getText() === "code") return true;
    if (ts.isBlock(n) || ts.isSourceFile(n)) return false;
  }
  return false;
}

function playerText(path: string): { text: string; line: number }[] {
  const src = readFileSync(path, "utf8");
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: { text: string; line: number }[] = [];
  const add = (node: ts.Node, text: string) => {
    if (text.trim() && !isCode(node)) out.push({ text, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node, node.text);
    else if (ts.isTemplateExpression(node)) add(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" … "));
    else if (ts.isJsxText(node)) add(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe("plain money words", () => {
  it("no Player-facing text uses an old word", () => {
    const hits: string[] = [];
    for (const path of files(ROOT)) {
      const rel = relative(ROOT, path);

      for (const { text, line } of playerText(path)) {
        for (const [re, use] of OLD_WORDS) {
          if (!re.test(text)) continue;
          if (ALLOW.some((a) => a.file === rel && text === a.text)) continue;
          hits.push(`${rel}:${line}  "${text.trim().slice(0, 90)}"  → use ${use}`);
        }
      }
    }
    expect(
      hits,
      "Player-facing text uses an old money word (see CONTEXT.md: see Paid entry). " +
        "Reword it; if the string is code a Player never sees, add it to ALLOW in src/plain-words.test.ts with a reason.",
    ).toEqual([]);
  }, 60_000);
});

/**
 * The Wallet speaks to people who have never used crypto: dollars in, Gemas to play, dollars out. It never uses the retired
 * yield-economy words (Lock, Advance, Redeem, Vault, Pro view, Season, Points) and never calls TXP "tickets" (CONTEXT.md, Paid entry).
 */
const WALLET_PATHS = ["app/(app)/wallet/page.tsx", "components/wallet", "components/deposit", "lib/wallet"];
const WALLET_WORDS: [RegExp, string][] = [
  [/\b(?:ETH|Ethereum|HYPE|EVM)\b/i, "Solana and USDC"],
  [/\bstak(e|es|ed|ing)\b/i, "(nothing: money is dollars)"],
  [/\bAPY\b/i, "(nothing)"],
  [/\byield\b/i, "(nothing)"],
  [/\block(s|ed)?\b/i, "(nothing)"],
  [/\badvances?\b/i, "(nothing)"],
  [/\bredeem(s|ed)?\b/i, "Cash out"],
  [/\bvault\b/i, "Wallet"],
  [/\bpro view\b/i, "(nothing: there is one Wallet)"],
  [/\bseasons?\b/i, "Tournament"],
  [/\bpoints?\b/i, "TXP"],
  [/\btickets?\b/i, "TXP"],
];

describe("wallet words", () => {
  it("the Wallet and the Buy Gemas and Cash out sheets use only the paid-entry words", () => {
    const hits: string[] = [];
    for (const target of WALLET_PATHS) {
      const path = join(ROOT, target);
      for (const file of target.endsWith(".tsx") ? [path] : files(path)) {
        for (const { text, line } of playerText(file)) {
          for (const [re, use] of WALLET_WORDS) {
            if (re.test(text)) hits.push(`${relative(ROOT, file)}:${line}  "${text.trim().slice(0, 90)}"  → use ${use}`);
          }
        }
      }
    }
    expect(hits, "The Wallet uses a retired money word: say Gemas, USDO, TXP, Tournament, Pool, Purchase Fee, Cash out.").toEqual([]);
  }, 60_000);
});

/**
 * The Tournament page, the claim screen and the top-bar plate: never the random draw's source or other plumbing (DESIGN.md
 * "Plain words, no plumbing"), never the retired Season words, and TXP is never "points" or "tickets" (CONTEXT.md).
 */
const TOURNAMENT_PATHS = ["app/(app)/tournament", "components/tournament", "components/shell/PoolChest.tsx", "lib/tournament/words.ts", "lib/tournament/notices.ts", "lib/tournament/check.ts"];
const TOURNAMENT_WORDS: [RegExp, string][] = [
  [/\bVRF\b|\bORAO\b|magic ?block|\boracle\b/i, "(nothing: \"the random number\", \"the answer recorded on chain\")"],
  [/\bkeeper\b|\bprogram\b|\binstruction\b|\bdevnet\b/i, "(nothing)"],
  [/\bseasons?\b|\bleaderboard\b/i, "Tournament"],
  [/\bpoints\b/i, "TXP"],
  [/\btickets?\b/i, "TXP"],
];

describe("tournament words", () => {
  it("the Tournament page, the claim screen and the top-bar plate use plain words", () => {
    const hits: string[] = [];
    for (const target of TOURNAMENT_PATHS) {
      const path = join(ROOT, target);
      for (const file of /\.tsx?$/.test(target) ? [path] : files(path)) {
        for (const { text, line } of playerText(file)) {
          for (const [re, use] of TOURNAMENT_WORDS) {
            if (re.test(text)) hits.push(`${relative(ROOT, file)}:${line}  "${text.trim().slice(0, 90)}"  → use ${use}`);
          }
        }
      }
    }
    expect(hits, "Tournament copy names plumbing or a retired word: see DESIGN.md \"Plain words, no plumbing\" and CONTEXT.md TXP.").toEqual([]);
  }, 60_000);
});
