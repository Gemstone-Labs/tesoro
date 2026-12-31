import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Next.js bundles its own `buffer` (v5) for the browser: no readBig*/writeBig* methods. A Position read through one
// threw in the browser, was caught, and the Vault showed every Gema as Pending. Read and write through a DataView.
const BIG_BUFFER = {
  selector: "MemberExpression[property.name=/^(read|write)Big/]",
  message: "The browser's Buffer has no BigInt methods. Use a DataView (rdU64/rdI64/u64 in lib/chain/native.ts).",
};
// Whoever sends finds out what became of it, also when the reply is lost.
const SENDS = [
  {
    selector: "CallExpression[callee.property.name=/^(sendRawTransaction|sendTransaction|sendEncodedTransaction|confirmTransaction)$/]",
    message: "An error from this call does not mean the transaction failed. Send through getChain().sendBase / sendSigned / sendSignedRaw, or sponsoredSend.",
  },
  { selector: "CallExpression[callee.name=/^sendAnd(Confirm|Send).*Transaction$/]", message: "Send through getChain().sendBase / sendSigned / sendSignedRaw, or sponsoredSend." },
];
// A request nobody answers held its screen for ever.
const WAITS = [
  { selector: "CallExpression[callee.name='fetch']", message: "This can wait for ever. Use fetchInTime (lib/time-limit.ts)." },
  { selector: "AssignmentPattern[right.name='fetch']", message: "This can wait for ever. Use fetchInTime (lib/time-limit.ts)." },
  { selector: "NewExpression[callee.name='Connection']", message: "Its calls can wait for ever. Use openConnection (lib/chain/connection.ts)." },
];
const restrict = (...selectors) => ({ "no-restricted-syntax": ["error", ...selectors] });
const TESTS = ["**/*.test.ts", "**/*.test.tsx"];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Anchor accounts decoded from the IDL JSON are untyped at compile time.
    files: ["src/lib/chain/**", "src/server/**", "src/games/block-puzzle/chain.ts", "src/games/block-puzzle/live-chain.ts", "src/games/holdem/chain.ts", "src/games/holdem/useHoldemMatch.ts", "src/games/trading-duel/chain.ts", "src/games/trading-duel/useDuelMatch.ts", "src/games/vanguard/chain.ts", "src/games/vanguard/useVanguardMatch.ts", "src/components/match/MatchRoute.tsx"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  { files: ["src/lib/**", "src/games/**", "src/components/**", "src/app/**"], ignores: TESTS, rules: restrict(BIG_BUFFER, ...SENDS, ...WAITS) },
  { files: ["src/server/**"], ignores: TESTS, rules: restrict(...SENDS, ...WAITS) },
  {
    // Where the sends are. Base layer: `sendSettled`, and the server's own two (its page asks `outcome`). The rollup's: `TeeSender` and
    // `sendTee`. The four Games' `sendBase` sends their own finish steps, for the keeper too: the chain takes each once and nobody pays twice.
    files: ["src/games/block-puzzle/{tx,chain,live-chain}.ts", "src/games/{holdem,trading-duel,vanguard}/chain.ts", "src/games/railcar/useRailcar.ts", "src/lib/chain/tee-sender.ts"],
    rules: restrict(BIG_BUFFER, ...WAITS),
  },
  { files: ["src/server/demo-advance.ts", "src/server/sponsor/{chain-send,completion,env}.ts"], rules: restrict(...WAITS) },
  { files: ["src/lib/time-limit.ts", "src/lib/chain/connection.ts"], rules: restrict(BIG_BUFFER, ...SENDS) },
  {
    // Screens that listed finished Matches from the live chain list showed "none yet" to Players with many: a finished
    // Match's account is closed, and only the Match history still has it.
    files: ["src/app/**", "src/components/**"],
    ignores: ["**/*.test.ts", "**/*.test.tsx", "src/app/api/**"],
    rules: {
      "no-restricted-imports": ["error", { paths: [{ name: "@/lib/chain/history", importNames: ["accountHistory"], message: "The live list misses closed Matches. Use useMyHistory() from @/lib/chain/useMyHistory." }] }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
