# Tesoro

Tesoro runs on Solana. Buy Gemas with USDC or USDO, then enter a Match with 1, 5 or 10 Gemas. A public win earns 100 TXP per Gema entered. A private Challenge awards both entries to the winner and gives neither Player TXP. There is no Match fee.

Each Tournament draws prizes in USDO. Your share of the TXP determines your chance on each draw. Small prizes arrive automatically. Big prizes need an identity check and a claim before the deadline. Cash out USDO for USDC, less the Cash-out Fee.

**Devnet rehearsal.** Tokens have no real value. Check [deployments](docs/deployments.md) for which version is live.

## Architecture

- `programs/tesoro_core` handles purchases, the Reserve, Matches, TXP, draws and cash-outs.
- Block Burst, Hold'em, Trading Duel and Vanguard use two-player Tables. Railcar runs rides for 5–100 Players at 1 Gema each.
- `crates/` holds shared rules. `app/` contains the Next.js client, server and transaction builders.
- The [keeper](keeper/README.md) handles Tournament runs, settlement and Table upkeep.

## Quick start

Requires Node 22 and pnpm 10.

```bash
pnpm install
NEXT_PUBLIC_DEV_WALLET=1 pnpm dev   # http://localhost:3000, with a dev-only local wallet
```

Open `/play?dev=demo` for fixtures. Live play requires the matching devnet programs, keeper and app configuration. See [app/.env.example](app/.env.example).

<details>
<summary><b>Programs, keeper and checks</b></summary>

Programs need Rust 1.97.1 (pinned), Anchor 0.31.1 and Solana platform tools v1.54 installed at `~/.cache/solana/v1.54/platform-tools` (one `cargo build-sbf --tools-version v1.54` puts them there).

```bash
pnpm build:programs                       # SBPFv3, platform tools v1.54 run by path, every rustc checked (an unpinned Anchor build fails)
cargo test --workspace
scripts/check-sbf-deployable.sh           # devnet's own deploy checks on the built programs; sends nothing (needs Rust 1.99.1)

pnpm --filter @tesoro/keeper exec tsx src/paid-devnet-cli.ts --dry-run
pnpm --filter @tesoro/keeper test

pnpm build:app
pnpm --filter @tesoro/app typecheck       # generates the route types first, so it works in a fresh checkout
pnpm --filter @tesoro/app exec eslint src
pnpm --filter @tesoro/app test
pnpm --filter @tesoro/app storybook       # every screen on fixtures, http://localhost:6006
```

`pnpm install` turns on the git hooks in `.githooks`, which run the checks listed in [`lefthook.yml`](lefthook.yml) and need [lefthook](https://lefthook.dev/install) on your `PATH`. A commit is refused when it holds a secret, a staged app source that fails lint, or unformatted Rust in `programs/` or `crates/`. A push to GitHub that changes the app, the keeper or the workspace's dependencies is refused when the app or the keeper does not type-check, or when files on disk differ from the pushed commit. Both hooks check the files on disk, so a commit can still miss a file that was never staged; the push check is the one that compares with the commit.

</details>

## Learn more

- [`CONTEXT.md`](CONTEXT.md): the glossary. Its terms are used verbatim in code and UI.
- [`docs/adr/`](docs/adr/): the decisions behind the design.
- [`docs/deployments.md`](docs/deployments.md): every deploy and smoke test, with signatures.
- [`SECURITY.md`](SECURITY.md): reviews, known risks and how to report an issue.

## Team

Built by [Gemstone Labs](https://github.com/Gemstone-Labs): Lawrence (CEO) and Ailton (CTO).

## License

[Apache License 2.0](LICENSE)
