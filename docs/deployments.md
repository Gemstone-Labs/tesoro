# Deployments

## Required account-size preflight

Before a Solana program upgrade, build the candidate with `pnpm build:programs`. The build now compiles host probes of the program's actual `SPACE`, `INIT_SPACE`, and dynamic size formulas, checks discriminator coverage, and binds the resulting manifests to the Rust inputs, IDLs and built ELF hashes. Check all six programs together, including Railcar.

Run against the intended testnet, retaining the JSON and terminal report:

```sh
python3 scripts/predeploy-size-check.py check \
  --rpc https://rpc.magicblock.app/devnet --out account-size-preflight.json
```

Devnet state is disposable (founder, 2026-10-25): legacy or broken test accounts are skipped or retired, never migrated or proven compatible. Every program-owned account is classified, and the report has two parts:

* **Current state.** The checker verifies the accounts each program derives and reuses. Resolve any size mismatch before the upgrade.
* **Legacy state.** The report lists skipped disposable records and unknown discriminators by type.

A type that is in neither set, a missing or stale build seal, a failed RPC or incomplete schema coverage refuses the check: classify every new account type in the script. This command sends no transactions.

The metadata-only inventory (`collect --metadata-only`, followed by `check --inventory-only`) is useful before a rebuild and **always exits nonzero**. It cannot approve an upgrade. Delegated rollup accounts are not scanned (disposable on devnet); a same-size field reinterpretation still needs review.

Run `python3 scripts/test-predeploy-size-check.py` to exercise the manifest and inventory checks.

## Railcar upgrade routine

A Railcar upgrade is not done until `pnpm --filter @tesoro/keeper exec tsx scripts/railcar-setup.ts --check` passes (exit 0, every setup step done). tesoro_core lists a Game by the deploy slot and hash of the build it approved, so every upgrade leaves `list-game` to do until the admin re-lists the new build (`railcar-setup.ts --send`, the founder's word on devnet); the upgrades of 2026-11-11 and 2026-11-24 skipped it and Railcar earned no Points, sponsored nothing and took no Backing for 13 days (ticket 38). The check sends nothing; a nonzero exit names the steps left.

## App release · production 2026-12-25 (UTC)

Founder accepted `6179fb68` on staging; `main` moved from `114b9096` to it (fast-forward), Vercel deployment `tesoro-arui744mo`. It holds the first-visit fixes, the lighter front page, the server limits and 18+ check, and the fix for a purchase or cash-out that could be paid twice after a slow confirmation.

- New on Production and Preview: `TESORO_CLUSTER` and `NEXT_PUBLIC_TESORO_CLUSTER`, both `test`. The public one is fixed at build time.
- No program or migration change. The keeper stays on `7b05c5da`.
- Checked live signed out only: 12 pages answer 200, no page errors on the front page, Play, Tournament and Help at 390 px.

## Second audit release · six programs, devnet 2026-12-25 (UTC)

Founder approved the window 2026-12-24. Built from `int/audit-fixes-23-12-2026` at `7b05c5da` with the deployment keys (`scripts/build-programs.sh`, SBPFv3; account sizes sealed, IDLs equal to the app's). What the release fixes: `docs/security/audit-2026-12-24.md`.

| Program | Upgrade slot | Signature | New `.so` sha256 | Size |
|---|---|---|---|---|
| tesoro_core | 536786246 | `3PAdGhyf...` | `ac8f5ea81b3160c06ed56922be6f02c73c74509cb993e120f7bee600eaf2eeab` | 1,178,240 B (was 1,179,088) |
| block_puzzle | 536786443 | `39rKBXE5...` | `15be50a70b836799f88cba6f75438a6456648401c04b3211f02d4112132b6335` | 963,664 B (was 961,288) |
| holdem | 536786492 | `5CiNpqjW...` | `439a18a7b6a6f4b00f550ec35fb20c415e772fe5323be2ac0832017d31db459e` | 927,568 B (was 927,472) |
| trading_duel | 536786442 | `3vQSAUtL...` | `a585986707b402e73c1272b0ffb84ac4becd7938075aa74ca08d6b4b1b625f51` | 711,480 B (was 710,888) |
| vanguard | 536786492 | `2C6UsrmD...` | `b834c00347b6b69267dc9ba1fda4a1f45315fe9999e5f48a43d60f46fc3ee912` | 1,053,032 B (was 1,052,088) |
| railcar | 536786417 | `4NGBVi6n...` | `675842a083552a5ba1ecd24d8c9db3734dca9e5cb5ad7750c59c89b96fb41775` | 846,224 B (was 849,040) |

- Closed first: production and staging redeployed with `TESORO_ENTRIES_CLOSED=1`, all five Games unlisted, keeper timers stopped, every Table at rest with no reserved ring slot. `account-inventory.ts` exit 0 before the core upgrade (slot 536786232) and after it (slot 536786353): 0 Matches, 0 cars, 865 unknown accounts both times.
- Verified: each on-chain ProgramData dump equals the build. Buffers consumed.
- Block Burst's Board changed layout: TableConfig generation 2 to 3 (`4qp1xA7g...`), 12 new Tables created, delegated and seated. All 48 new Table, Board and Vault addresses held 0 lamports before. The generation 2 Tables are abandoned with their rent.
- All five Games listed for the new builds until 2027-12-25, Block Burst last, after three settled Matches. `railcar-setup.ts --check` passed (14 of 14).
- Keeper on nave: `7b05c5da`, 559 tests passed there, units reinstalled with the 3 s connection setting.
- Staging `476023de` (same tree as `7b05c5da`).
- **Shared devnet:** Helius sends every confirmed join to production's webhook. While production runs an older release it assigns Tables by the older rules, to staging's Matches too. Production was therefore redeployed on its own commit with an empty `TESORO_TABLE_OPERATOR_SECRET_KEY` for the window. The next production release must be a normal deployment without that override.
- Proven live with test wallets on the release commit: Block Burst (Pots, a reload mid-Match, moves in the hidden last 10 s), Trading Duel, Hold'em, Vanguard (turn clock, capture, a Two-Step Turn), a five-rider Railcar ride, a rider on a Break stepped off with the entry back, and an absent opener: no table, both entries back after 5 min, or a table 14 s after the opener's return.
- A table for an opener who returns more than about 20 s after the join comes from the webhook, which reaches production only. Staging refunds that Match at 5 min until production runs this release.
- Rollback: `rollback-<program>.so` in `~/.cache/tesoro-tmp/audit-27/deploy2/`; a Block Burst rollback also needs a generation above 3 with Tables from the old build. Programs that shrank (core, railcar) need an extend first if the CLI does not resize them.

## Runtime perf 09 and 10 · vanguard and block_puzzle, devnet 2026-12-20

Founder approved 2026-12-20. Built from `feat/runtime-perf-int-19-12-2026` at `a6f79f98` with the deployment keys on the VPS (`scripts/build-programs.sh`, SBPFv3; keys removed after); `check-sbf-deployable.sh` OK against devnet. The built IDLs equal the app's (`block_puzzle.json` sha256 `e364935d...6407`, `vanguard.json` `e99d3972...fd13`). Deployer `7zr1j185...qh7M` via `https://rpc.magicblock.app/devnet`, send CLI 4.0.3. Deployer balance 46.122 SOL before, 46.093 after.

| Program | Upgrade slot | Signature | New `.so` sha256 | Size |
|---|---|---|---|---|
| vanguard | 535291828 | `3dYWtnmQ...` | `d1405171e194896afbfeb74bf33e4f65ce6bfa1b983f104f2e4d2f333585b121` | 1,052,088 B (was 1,053,648) |
| block_puzzle | 535292009 | `4ew5y7us...` | `fd438752fa9edbb651132b7d400771829e25d8990aea89369a0e77144af6eeb1` | 961,288 B (was 952,392) |

- Write-buffer then `program upgrade`, one program at a time. The 4.0.3 upgrade resized the ProgramData itself (block_puzzle grew 8,896 B with no separate extend; ProgramData is now 961,333 B and 1,052,133 B).
- Verified: each on-chain ProgramData dump hashes to the build, and `https://devnet-tee.magicblock.app` serves the same bytes for both (LoaderV4 account, same length and hash). Both upgrade buffers were consumed; none left. (An unrelated buffer `G33Nogg8...` belongs to another session.)
- **Missed step, fixed 2026-12-21 04:04Z:** the upgrade changed each program's deploy slot, so `GameRecord.approved_slot` no longer matched and the app refused new Matches of both Games ("This Game is being upgraded…") on production and staging for about 25 hours. Re-listed for 365 days with `keeper/scripts/register-game.ts <id> --list --keypair <admin> --listed-days 365` (dry run first): block_puzzle build `d2717cdc…` tx `4LV8dUBd...`, vanguard build `708ffc41…` tx `43e22s7e...`, both until 2027-12-21. Every program upgrade must end with `--list` for that Game.
- Matches played 2026-12-21 (staging check, Seeker on staging vs a dev wallet on the integration code): Block Burst won, lost, lost and drew; one move at 00:05 (hidden phase, `play_hidden`) is in the chain record (seat 0: 118 points, 23 moves). Vanguard 6 moves each, won on the opponent's third missed turn. TEE compute cap: none below 1.4M (measured 2026-12-20).
- Rollback: upgrade back to the pre-upgrade dumps in `~/.cache/tesoro-tmp/runtime-perf/deploy/`: `vanguard-before.so` (sha256 `e3a61eb4c6b31562b15570541e38ae02f94e255682ac316252f1fc0dbe299b25`, 1,053,648 B, so Vanguard needs an extend of at least 10,240 B first) and `block_puzzle-before.so` (`9707d867c31375ce3fd423efcf4a560138c72322cff6fc6843015f66e47f742a`, fits as is). Both equal the cutover builds.

## Free test USDC · devnet 2026-12-17

- The test USDC mint `a6gJynmJugpi276gvwq9ZWfwwVQV9u5UV5eidiKAnkN` now has the single-purpose minter `3B8JzgjfSoMeCndmWi3G3BxTs4FxRNPrM4RkzxhiDLV3` as mint authority (was the deployer; tx `4gwKXWiS…`). The minter key is `~/.config/tesoro/test-usdc-minter.json`; Vercel holds it as `TESORO_TEST_USDC_MINTER_SECRET_KEY`.
- On the test cluster, Buy Gemas mints the USDC a wallet is short before the purchase (`/api/test-usdc`, app/src/server/test-usdc.ts). The relayer pays the fee and any new token account (at most 2 SOL of rent a day). It refuses unless the Config's USDC mint has the minter as authority, so it can never mint on mainnet.
- `paid-devnet-cli --mint-test-usdc` now takes `--keypair ~/.config/tesoro/test-usdc-minter.json`. To take the mint back: `spl-token authorize a6gJ… mint <deployer> --owner <minter key>`.

## Product backlog 11 · trading_duel SOL only, devnet 2026-12-16

Built from main `5da3b17f` with the deployment keys on the VPS (`scripts/build-programs.sh`, SBPFv3): `trading_duel.so` 710,888 B, sha256 `d7d74512bd574b53…`, e_flags 3; `check-sbf-deployable.sh` OK against devnet. The other five programs rebuilt equal to the live cutover files (`9707d867`, `183f024b`, `9d71244d`, `c31aa8c5`, `e3a61eb4`). No Trading Duel Match was open or active (the 5 Match accounts left are old-core layout), so nothing refunded.

- Extend by 10,240 B (ProgramData was 710,880 B), buffer `8AzbjL4h…`, upgrade `55CDWbX6…` at slot 533844358; the on-chain dump equals the build.
- `register-game.ts CNETsX9G… --list` (dry run 366,046 CU, then sent `5rS1xaPh…`): listed for build hash `57247d7b…` until 2027-12-16.
- IDL: the app file is current (only `errors` differ, which `sync-idl.mjs` keeps from the app; 6007 reads "Trading Duel plays SOL only").
- Rollback: the previous file is the release build `c7afb519…` (dump kept in `~/.cache/tesoro-tmp/product-backlog/ship/trading_duel-live-dump.so`); a rollback is another upgrade plus `--list`.

## Paid entry 05 · Devnet cutover 2026-12-16

The window ran B1 (freeze) at 15:31Z to the B12 gate at 16:32Z. C1 opened Tournament 1 at 16:31:51Z; that is the point of no return, so problems after it are fixed forward.

| Program | Upgrade slot | Build |
|---|---|---|
| tesoro_core | 533750684 | SBPFv3 |
| block_puzzle | 533751332 | SBPFv3 |
| holdem | 533751436 | SBPFv3 |
| trading_duel | 533751520 | SBPFv3 |
| vanguard | 533751630 | SBPFv3 |
| railcar | 533751716 | SBPFv3 |

- Built with `--arch v3`: devnet (Agave 4.5, SIMD-0500) refuses to deploy SBPFv0. The send CLI must be Solana 4.0.3.
- The canary read the served executable on base and on the rollup; both matched the manifest.
- Sponsor lookup table `HcQqickL…` extended to 35 addresses.
- Supabase migrations 0029, 0030, 0031 and 0032 applied to production, in order.
- The keeper runs as timers (tournament run, safety sweep) at the release commit. The `tesoro-keeper` service stays stopped.
- main was pushed as `7f832d0e`. That is the release plus a `.vercelignore` fix: `next build` typechecks `rules.test.ts`, which imports `crates/tournament_rules/tests/vectors.json`.
- Config uses the test USDC mint. Sponsor caps are 3 SOL a day overall and 1 SOL per Account. The Games and Railcar are listed.
- Tournament 1:
  - Sealed with 3 records and drawn by MagicBlock VRF; 11 big prizes resolved. The keeper's draw was asked by hand, because of ticket 24.
  - Grand prize claimed (tx `4TqdMy9W…`).
  - Railcar car 22 settled (`Finalize+SettleManySeatMatch` tx `eSzSTtgHQ8P6…`, 667 B through the lookup table).
- 1v1 under paid entry, Tournament 3 (bots paired through the sponsor):
  - open `4EnsE98N…` 523 B
  - join + AssignMatch `4eDGWSX7…` 772 B
  - `Finalize+SettleMatch` `5BrYhqfq…` 649 B
  - `CloseMatch` `5zqyWY2v…`
- `paid-bots --pair` now needs `--app`. It used to send the open and the join from the wallets, so no table was ever assigned (ticket 07 moved assignment into the sponsor). Every Tournament 1 bot Match was refunded with `refund_untabled`.
- Not proven yet: the ORAO backup draw (ticket 20), and the phone checks (tickets 10 and 22).
- Follow-ups:
  - Ticket 23: profile save is no longer sponsored.
  - Ticket 24: the draw timer aliases with the 150 s MagicBlock windows.
  - Ticket 25: a join whose table request fails has no backstop.
  - The block_puzzle IDL is missing error 6047 `NotUntabled`.

## Paid entry 05 · Devnet rehearsal prepared 2026-12-12

**No deployment or live draw yet.** Use a dedicated six-decimal test USDC mint with the deployer as mint authority. Issue test USDC only to the five bots until the rehearsal ends. The earlier unsigned setup used a different mint and sent zero transactions.

### What the rehearsal should pay

Ana and Ben each buy 180 Gemas. Cy, Dee and Eli each buy 10. At the proposed 15% Purchase Fee the five wallets pay 390 devnet USDC, the fee account receives 58.5 and the Pool receives 331.5 USDO. The Reserve and USDO supply both increase by 331.5.

Ana and Ben play three decisive public Matches at 10 Gemas and one private Challenge at 5 in each of the four table Games. The twelve public wins earn 12,000 TXP. Private wins pay 10 Gemas and earn no TXP. A five-rider Railcar with three finishers adds 151, 62 and 37 TXP. With 12,250 TXP, the 0.019 cap freezes 232.75 USDO. The plan sets aside four automatic 25 USDO prizes, a 58.1875 grand prize and ten 5.81875 big prizes. Results depend on actual finishes and any other Players.

In the five-bot LiteSVM test the grand winner passes test KYC and claims. With only five wallets, at least six of the eleven big draws repeat a winner. Those prizes go straight to Rollover. The remaining unique winners leave their claims to expire. After cashing out the small and grand prizes, 173.3125 remains in Rollover, Reserve and supply. The test uses fixture TXP and a simulated MagicBlock callback. It does not prove live gameplay or delivery by either randomness provider.

### Before the orchestrator starts

- Confirm the coordinated release window. Production and the VPS keeper share devnet. Keep admissions paused through the cutover. Use a build that includes tickets 12 and 13 (integration fc58e730). Build with the deployment keys in the release environment and run the account-size preflight above. Test builds made with `--throwaway-keys` are for LiteSVM only.
- Confirm the settings with the founders. The rehearsal uses 15% purchase and 5% cash-out, 25% grand, ten at 2.5% each, 50% in whole 25 USDO prizes up to 4,096, and 19,000 millionths per TXP. The clock is one hour, 60 seconds of grace, ten minutes of review and two hours to claim. These are test values. The sponsor caps are 3 SOL for Accounts and 1 SOL for Profiles.
- Coordinate Core, the four table Games, Railcar, keeper and app. Apply history migrations 0029 through 0032 in order. Configure the test KYC signer and provider, history and the Tournament timer. Prepare five fresh bot wallets with SOL for rent and fees. Fund them separately from the rollback reserve. Keep bot and KYC keys separate from the admin.
- Sponsor lookup table (tickets 12 and 19), after the program deploys: `node app/scripts/sponsor-lookup-table.mjs extend <payer-file> HcQqickLYCgnPkkmWZgHFjq5sThNeow19WnLZDwKF3KZ CHbSyR6HQ3XYyqNBFBqANmBGsRcB9kVjGWiX92WQK2ms` (the payer is the table's authority, the deployer `7zr1j185…`; it reads Railcar's Table count from its config and sends the missing addresses in batches of 25). Then `node app/scripts/sponsor-lookup-table.mjs check HcQqickLYCgnPkkmWZgHFjq5sThNeow19WnLZDwKF3KZ` must exit 0: it reads each Game's operator and Railcar's Tables at one slot and lists anything the table lacks. Keep the table first in `TESORO_SPONSOR_LOOKUP_TABLES`, set `KEEPER_LOOKUP_TABLES` to it in the VPS keeper env (the Railcar sweep sizes and sends a full car's finalize with it), restart the keeper, and restart the sponsor or wait five minutes before enabling settlement. If a Game's operator or Railcar's Table count changes later, run `check` again. Check registered Games, listings, Tables, permissions, operator funds and price feeds.

Read-only preflight (ticket 19) at devnet slot 532730249 on 13 December 2026: production and staging list `HcQqickLYCgnPkkmWZgHFjq5sThNeow19WnLZDwKF3KZ` then `AdEzQnnAPAnMAtoPWNYpCVEC8raiCGZwwTbZgEhLYPoG`; both active, authority `7zr1j185…`. All four Games' operator is `CHbSyR6H…`, Railcar has 2 Tables. `check` needs 35 addresses and the first table lacks 25: the 19 of 29 found on 12 December plus Railcar's authority, event authority, Game record, ProgramData and both Tables. The VPS keeper env names no lookup table. No extension sent.

### Commands and evidence

From `keeper/`, run the following checks before any send. The first command reads devnet and uses disposable public keys by default. The second sizes all 16 pairs offline.

```sh
pnpm exec tsx src/paid-devnet-cli.ts --dry-run
pnpm exec tsx src/paid-bots-cli.ts --dry-run
pnpm exec tsx ../app/scripts/paid-play.mjs --dry-run
PW=/path/to/playwright-core node --test ../app/scripts/paid-play-check.mjs
pnpm exec tsx src/tournament-run-cli.ts --dry-run
```

Use an isolated local development server with the matching build, test cluster, `NEXT_PUBLIC_DEV_WALLET=1`, all Games enabled, the test ID provider, and working history and sponsor services. Only use five disposable devnet wallets. The driver loads each wallet into its own ephemeral browser context at the trusted loopback origin. Set `APP` to that origin, `PW` to the installed playwright-core directory and optionally `CHROMIUM` to the executable. The browser check above runs only against local control fixtures. To drive the real Railcar screen, start Storybook from `app/` and, from `keeper/` like the commands above, run `BASE=<storybook origin> PW=... node --test ../app/scripts/railcar-rehearsal-check.mjs`: five pages share one car, board, wait for Step off and Jump last to first, each Jump after the one before lands.

For the approved window only, capture stdout and confirmed signatures. Set `ADMIN_FILE` to the deployer keypair path, `TEST_KYC_ADDRESS` to the separate test signer, `RELAYER` to the sponsor relayer address and `BOT_DIR` to a private directory containing `bot-0.json` through `bot-4.json`. Keep the directory and its hidden receipts across retries. The mint commands send immediately. Create the mint once and save the printed address as `USDC_MINT`.

```sh
pnpm exec tsx src/paid-devnet-cli.ts --create-test-usdc --keypair "$ADMIN_FILE"
```

Before setup, issue 180 test USDC each to bots 0 and 1 and 10 each to bots 2 through 4. Check each wallet balance and signature before retrying any issuance. Repeating it adds more tokens.

```sh
for i in 0 1 2 3 4; do
  wallet=$(solana address -k "$BOT_DIR/bot-$i.json") || break
  amount=10
  if [ "$i" -lt 2 ]; then amount=180; fi
  pnpm exec tsx src/paid-devnet-cli.ts --mint-test-usdc "$USDC_MINT" --keypair "$ADMIN_FILE" --to "$wallet" --amount "$amount" || break
done
pnpm exec tsx src/paid-devnet-cli.ts --dry-run --usdc-mint "$USDC_MINT" --kyc "$TEST_KYC_ADDRESS"
```

Setup creates the fee account, Config, USDO mint, Reserve and Rollover, selects ORAO backup and opens Tournament 1 and its Pool atomically. The hour starts immediately. Set `SPONSOR_FUND_SOL` to the separately budgeted SOL for rent repayments. Caps limit spending. The PDA needs funding above its own rent minimum. Verify each command before proceeding.

```sh
pnpm exec tsx src/paid-devnet-cli.ts --send --keypair "$ADMIN_FILE" --kyc "$TEST_KYC_ADDRESS" --usdc-mint "$USDC_MINT"
pnpm exec tsx src/sponsor-init-cli.ts --dry-run --accounts-cap-sol 3 --profiles-cap-sol 1 --relayer "$RELAYER" --fund "$SPONSOR_FUND_SOL"
pnpm exec tsx src/sponsor-init-cli.ts --send --keypair "$ADMIN_FILE" --accounts-cap-sol 3 --profiles-cap-sol 1 --relayer "$RELAYER" --fund "$SPONSOR_FUND_SOL"
```

Record the Tournament number once at the start of each run. Initial setup opens 1. For a later run use its actual open number. Keep that value through the claim and cash-out even after the keeper opens the next Tournament. Bots 0 and 1 need capacity for 16 Matches in that direction; pass `--rounds K` to the buy and pair commands when the run pairs only rounds 0 to K-1, and the capacity check counts only those. After a full run only four of 20 remain until the 24-hour window ends. Use fresh funded wallets for a second run inside that window. Keep the original wallets for outstanding claims.

```sh
TOURNAMENT=1
pnpm exec tsx src/paid-bots-cli.ts --send --tournament "$TOURNAMENT" --keys "$BOT_DIR" --buy "$BOT_INDEX"
pnpm exec tsx src/paid-bots-cli.ts --send --tournament "$TOURNAMENT" --app "$APP" --keys "$BOT_DIR" --pair "$ROUND_INDEX"
pnpm exec tsx ../app/scripts/paid-play.mjs --send --tournament "$TOURNAMENT" --app "$APP" --keys "$BOT_DIR" --play "$ROUND_INDEX"
pnpm exec tsx ../app/scripts/paid-play.mjs --send --tournament "$TOURNAMENT" --app "$APP" --keys "$BOT_DIR" --ride
# After the keeper seals, draws, resolves the big prizes and pays small prizes
pnpm exec tsx ../app/scripts/paid-play.mjs --send --tournament "$TOURNAMENT" --app "$APP" --keys "$BOT_DIR" --claim-grand
# After the claim deadline and the keeper's rollover
pnpm exec tsx src/paid-bots-cli.ts --send --tournament "$TOURNAMENT" --keys "$BOT_DIR" --cash-out "$WINNER_INDEX"
pnpm exec tsx src/paid-devnet-cli.ts --check-reserve --usdc-mint "$USDC_MINT"
```

Run the buy command for each BOT_INDEX from 0 through 4. After an interruption, reuse the same directory and Tournament. If boarding cannot be confirmed, inspect the recorded Railcar Match and its settlement receipt before any further purchase.

The pair command enters the way the app does: bot 0's open and then bot 1's join each go through the app's sponsor (`/api/sponsor/build`, `/api/sponsor/submit`), so the relayer pays and the join carries its table assignment. The app at `$APP` must run with `NEXT_PUBLIC_DEV_WALLET=1` and the sponsor and table operator configured. Wallets are their own seat signers. It prints the Match key and stops with an error unless the Match's Assignment is on chain: an untabled Match is only ever refunded. A rerun resumes from chain state (at the join, or at the table request). Alternate pair and play for indices 0–15. Wait for each Match to close and check the entries and TXP against history before proceeding. A closed Match may be a draw or refund. Run the ride once after the table Games. The driver attempts three Jumps, but Impact can come first. Verify the actual TXP and prize plan before sealing. A five-bot rehearsal needs at least 2,632 TXP for the 50% small-prize share to pay one 25 USDO prize at this cap. If the run falls short, record the shortfall and repeat the rehearsal. Use the claim command only for the drawn grand winner. The browser driver prints observed base-layer signatures. Confirm all missing signatures against the keeper, provider and rollup logs.

Save every purchase, pair, gameplay, ride, settlement, seal, draw request, provider answer, payout, claim, rollover and cash-out signature with its slot. Check the recomputed winners, the test-provider claim and the final Reserve and supply from a single bank. Record actual balances here. For ticket 07, capture a separate eligible backup window when MagicBlock has not answered for an hour. Verify a real 137-byte fulfilled ORAO account, `draw_from_orao`, and that `BackupAlreadyAsked` waits. A successful primary draw cannot also prove fallback. Keep the worktrees and build evidence until the live checks are complete.

## Seat keys 14: the seat key alone spends a bound Entry Ticket (2026-11-27)

The founder approved the window on 2026-11-27 (seat-keys ticket 14). Railcar and tesoro_core. A Ticket names its target Match (`target_tag`), and the seat key alone opens, joins, boards and opens a car with a complete Ticket bound to that Match; a Ticket with tag 0 still needs the wallet. No account size changes.

| Step | Value |
|---|---|
| Build | `sk/14-on-int-27-11-2026` 52ca8d5d (int 2aaa0c8b + ticket 14; full VPS check, `--throwaway-keys` build); `railcar.so` 927,424 B, sha256 7f448664…; `tesoro_core.so` 3,519,024 B, sha256 61ce05d9… |
| App first | main 6b0037ec: `open_ticket` sends a zero `target_tag` (production deploy and CI green before any upgrade) |
| Precheck | `next_car` 20, boarding Match `GQthziyY…` gone, both Tables over with next cars 20 and 21 not opened; setup check passed |
| Deployer | 17.2318 SOL, plus 1.5 SOL borrowed from `bridge-demo-owner` (`CyxB2TNx…`); the core buffer costs 17.88 SOL; 18.7098 SOL after both upgrades |
| Keeper | stopped before the Railcar upgrade, about three minutes |
| Railcar upgrade | slot 526991022, `64qo5HET…DyLceyZkR`; no extend; dump == build; rollback `~/.cache/tesoro-tmp/deploy-sk14-2026-11-27/rollback-railcar-before-sk14.so` (sha256 d7fddffd…) |
| Listing | `railcar-setup.ts --check` failed with list-game left, then `list_game` `3DgfT2Aj…yG2tPA`; `--check` passed (14 of 14) |
| Core upgrade | slot 526991346, `2mhmMNEa…PyX1at9V`; no extend; dump == build; rollback `rollback-tesoro_core-before-sk14.so` in the same folder (sha256 4c7965c2…, the 2026-11-08 program) |
| Keeper | VPS checkout d6f58651 to main 6b0037ec, 600 tests, restarted, healthz ok, no instruction error in the first six passes; `railcar-history-sidecar` active |
| Staging | origin/staging 1976b174 (tree == 52ca8d5d), alias tesoro-staging.vercel.app; `/play/railcar`, `/matches`, `/backing`, `/play` 200 |

Not verified at the time of writing: the five devnet checks on the ticket (an entry of more than 16 lines costs one wallet signature; a Railcar opener and a rider with a Ticket; the refusals and the tag-0 fallback). They need a wallet. The loan is repaid after they pass, because a core rollback needs the same buffer.

Rollback: core first from its rollback file, then Railcar from its own, `list_game` again, restart the keeper, put staging back on a tree equal to 2aaa0c8b. A Ticket opened with a tag under the new core is safe under the old one.

## Railcar upgrade: Table reuse after receipt cleanup (2026-11-24, second)

The founder approved it on 2026-11-24 (ticket 39). Railcar only. A Table whose last ride is over takes its next car once core has that car's receipt, or once the next car departed (base time) at or after the last car's absolute deadline, recorded in `Table.deadline_abs` (from the reserved bytes; nothing else moves). Tables that predate the field fall back to `over_at` + 13 d 23 h. Before this, a Table idle 14 days after its last car was stuck, because core closes receipts after 14 days (devnet Table 1, car 15).

| Step | Value |
|---|---|
| Build | int `feat/railcar-03-11-2026` a1a69103 (full VPS check merge-39.sh, cold pinned build); `railcar.so` 924,816 B, md5 4c030e5f…, sha256 d7fddffd…, carries the Railcar program id |
| Precheck | `next_car` 17, boarding Match closed; only car 15 open (Table 1, departed, its refund due 2026-11-25 10:25 BRT) |
| Railcar extend | none (fits the 933,456 B ProgramData) |
| Railcar upgrade | slot 525914896, `5LApTGMs…KDbJ3gQu`; dump == ELF; rollback `~/.cache/tesoro-tmp/deploy-39-2026-11-24/rollback-railcar-before-39.so` (== the morning's rules round 2 program) |
| Listing | `railcar-setup.ts --check` failed with list-game left, then `list_game` `VBfMyri7…R7cJgu`; `--check` passed (14 of 14) |
| Staging | origin/staging 673a64f4 (tree == a1a69103), preview tesoro-1w98isd0c, alias tesoro-staging.vercel.app |

The morning upgrade (below) left Railcar unlisted until `list_game` `63jwYFa1…buW7jN5V` (ticket 38). The same miss happened on 2026-11-11. The upgrade routine now ends with `railcar-setup.ts --check`.

Rollback: upgrade Railcar from the rollback file, run `list_game` for it, then put staging back on a tree equal to d4437ac4.

## Railcar upgrade: rules round 2 (2026-11-24)

The founder approved it on 2026-11-24 (Railcar decisions Q40, ticket 34). Railcar only: no core, keeper or migration change. Entry 100 Gemas, only the last three off are paid (no Early-jump refund), the smooth bomb curve (5 s safe, half of rides over by 25 s, 120 s cap), shorter warning leads, Brake 5 s. Each Table records the rules of its car in `rules` (formerly `reserved0[0]`, 3 = Q40); no account changes size.

| Step | Value |
|---|---|
| Build | int `feat/railcar-03-11-2026` d4437ac4 (program tree identical to 0c307088, whose full VPS check made a cold build with the pinned v1.54 tools); `railcar.so` 923,880 B, md5 e3aae6ac…, sha256 73a2eb5b…, carries the Railcar program id |
| Precheck | Config `next_car` 15; its `boarding_match` is car 14's Match, closed 2026-11-10; no Car account exists for cars 0-16, so no car is boarding or waiting for payout. The account-size preflight does not know Railcar yet; the layout is unchanged |
| Railcar extend | none (923,880 B fits the 933,456 B ProgramData) |
| Railcar upgrade | slot 525751957, `3NzjCwQB…ohGuc6dN`; dump == ELF; rollback `~/.cache/tesoro-tmp/deploy-34-2026-11-24/rollback-railcar-before-34.so` (== the 11-11 program, sha e9e74892…) |
| Core entry sizes | no call: devnet core `entry_sizes` are unset, so the default list 100 / 500 / 1,000 applies and already holds 100 |
| Staging | origin/staging ab198ee5 (tree == d4437ac4) |
| Deployer | 17.24 SOL after |

Rollback: upgrade Railcar from the rollback file, then put staging back on a tree equal to b61a0ec3.

## Railcar upgrade: later Tells are not promised (2026-11-11)

The founder approved it on 2026-11-11 (Railcar decisions Q39, ticket 27). Railcar only: no core, keeper or migration change. The public Table `tell` became flags (1 bolt, 2 sparks) and `false_screws` became `screws` (every screw heard), at the same offsets and size.

| Step | Value |
|---|---|
| Build | `rc/27-tells-not-promised-11-11-2026` 7d03256d (int faf8fad9 has the same tree); `railcar.so` 923,872 B, sha e9e74892…, carries the Railcar program id |
| Precheck | both Tables over (car 13 placed, car 14 refunded) on the rollup and on devnet, no car boarding, `next_car` 15 |
| Railcar extend | +10,240 B (data 923,216 → 933,456) |
| Railcar upgrade | slot 521061440, `4QThskFp…neqhtZ2G`; dump == ELF sha e9e74892…; rollback `~/.cache/tesoro-tmp/deploy-27-2026-11-11/rollback-railcar-before-27.so` (sha f0447eb1…, the 11-08 program) |
| Staging env | `NEXT_PUBLIC_RAILCAR_UNPROMISED_TELLS_FROM_CAR=15` for Preview (staging), set before the staging build. Production needs the same value when Railcar ships to main (prod reads the same devnet program); mainnet leaves it unset |
| Deployer | 24.30 → 24.24 SOL |

Rollback: upgrade Railcar from the rollback file, then put staging back on int 34454a6c and remove the env var. Cars opened under the new program would then replay with every Tell.

## Railcar W3 core and Railcar on devnet (2026-11-08)

The founder approved it on 2026-11-08 (Railcar decisions Q33/Q33a): core and Railcar ship together, staging first, and main only after the founder validates on staging. Staging and production share devnet programs and prod Supabase, so main first got a compatibility patch, e6a5f1a5 (Offers at 174 and 191 B, the Protections on cancel_offer / expire_offer / close_match), which works on both cores. The VPS keeper is on e6a5f1a5 (599/599 tests).

| Step | Value |
|---|---|
| Build | `feat/railcar-03-11-2026` fb2364ba (the .so files are from 8f86f128; fb2364ba only regenerated the IDL and fixtures). The full check passed (pid-final, pid-recheck). |
| `tesoro_core` extend | +200,000 B (data 3,336,120 → 3,536,120) |
| `tesoro_core` upgrade | slot 519982839, `4NKQdHji…pTaUuD`; dump == ELF sha 4c7965c2…; rollback `~/.cache/tesoro-tmp/deploy-2026-11-08/rollback-tesoro_core-before-w3.so` |
| Railcar deploy (new) | `ExpLHqvPEqbdEze5HaYWmnTsH9SXYa8jkXeuEvjRGzam` (the founder made the keypair), slot 519983000, `4GZ96BuL…yggG4kr`; dump == ELF sha f0447eb1…; 923,216 B |
| Games | not upgraded: built from main and from int they differ in 3 bytes of panic-location line numbers only |
| `grow-offers.ts --send` | 6 Offers 174 → 191 B, `5JhRK6i5…fZc6eh`; a re-run finds none |
| Supabase | `0027_railcar_history.sql` applied to prod in one transaction (204 history rows kept) |
| Account-size preflight (run after the upgrade; it should have run before) | `--program tesoro_core`: 922 current accounts ok; 36 fail, all predating W3 and unchanged by it: 23 PairState 51 B (current 115 B), 5 MatchState 776 B (current 840), 8 TicketHead 440 B (v1). They are legacy devnet accounts, to retire per the 2026-10-25 policy; an old PairState can still break a rematch of that pair, on main too. The script doesn't know Railcar yet (add it). Report: VPS `~/builds/rc-wt/account-size-preflight-2026-11-08.json`. |
| Deployer | 30.03 → 24.30 SOL (faucet top-up first) |

Still to do: the Railcar setup (Game listing, config, sponsor, fuel, Tables, vault), the staging push, and the live ride checks (ticket 15).

## Ticket 55: Positions gain `stake_rate_high` (launch-rules upgrade, not deployed)

The tesoro_core change grows `PositionState` from 235 to 243 bytes. The new program cannot read a 235-byte Position until
`migrate_position` rewrites it, and settlement and a holder's Redeem read the Source's Position, so the upgrade and the sweep run
in one paused-keeper run. Founder's word required.

1. **Step-1 release first (its own deploy, before any program change):** app and keeper read both layouts
   (`app/src/lib/chain/position-size.ts`), the new IDL, and the "updating" copy for `AccountDidNotDeserialize`. Keeper on the VPS
   redeployed on it (it pauses nothing in the app).
2. **Dry run:** `pnpm --filter @tesoro/keeper exec tsx scripts/migrate-positions-55.ts --so target/deploy/tesoro_core.so`. It reads
   only and needs no key. Checks: every RPC's genesis hash (read and send RPCs devnet, `--mainnet-rpc` mainnet); no other program
   upgrade (`solana program deploy|write-buffer|extend|upgrade`, `anchor deploy|upgrade`) on this machine or on the keeper host,
   where a failed check counts as a refusal; tesoro_core's upgrade authority and the Config admin are the deployer; the deployer
   holds the buffer rent, the extend rent, write-buffer's fees and 40,640 lamports a Position; mainnet has 0 stake Positions. It
   also lists devnet Positions by layout and legacy stake Locks whose holders are owed more than their custody. 2026-10-28 on
   devnet: 83 Positions of 235 bytes (0 stake), 0 of 243, deployer 42.46 SOL against 16.10 SOL needed, extend by 15,768 bytes,
   5 migration transactions of up to 20 Positions.
3. **Run:** the same with `--send --keypair ~/.config/solana/dev-2026-10.json`. It stops the keeper and requires systemd to say
   `inactive`. Unless ProgramData already holds this .so, it extends, checks again for other upgrades, writes the buffer and
   upgrades. It then migrates every 235-byte Position and scans again until a scan finds none of any kind. Last, it starts the
   keeper and requires `active` and a `/healthz` with a finished pass. Only a re-run whose ProgramData already holds the .so skips the upgrade
   (it compares the bytes); the sweep and the keeper steps always run. A failure after the keeper stops prints the keeper's state,
   whether the program was upgraded and the deployer's buffers. Before the upgrade it starts the keeper again; after it the keeper
   stays stopped until a re-run finishes the sweep.
4. **Post-checks:** stake Positions listed and decoded in `/wallet`; an Unlock of a migrated devnet Position pays as before; a fresh
   stake Lock runs Advance, landing and Unlock; no 235-byte Position left (dry run again).

`retire_position` and the keeper's retire plan close only Positions shorter than 235 bytes.

## Seat keys on devnet (2026-11-04, fixes 2026-11-05 and 2026-11-06)

The wallet signs a Match entry once; a key made on the device for that Match (the seat key) plays it. Source: commit `34705495` (programs = `a05bb7c4` ELFs, `SHA256SUMS` checked), from the deployer `7zr1j185…qh7M` through `https://rpc.magicblock.app/devnet`, keeper stopped for the window. Each program was extended, upgraded and its live dump compared with the ELF. Rollback dumps: `~/.cache/tesoro-tmp/sk-rollback/`; receipts: `~/.cache/tesoro-tmp/sk-deploy/receipts.md`.

| Program | Upgrade slot | Signature | sha256 |
|---|---|---|---|
| `tesoro_core` (extend +162,000 → 3,336,120 B) | 518610479 | `45omnHKe…7F5wH2Y` | `b04247b8…` |
| `block_puzzle` (extend +10,240) | 518610621 | `4bqrtWGg…pQfonDsc` | `a14e6c04…` |
| `holdem` (extend +10,400) | 518610706 | `4f4zWBpx…4cpuaNwZX` | `0776b7eb…` |
| `trading_duel` (extend +10,240) | 518610781 | `3TFMp4TP…eRZU33W8E` | `7a996ec5…` |
| `vanguard` (extend +10,240) | 518610882 | `5Y4gNFRg…VrVJS1rQmqg2` | `5f655e2d…` |

Layouts changed: the Match record +64 B, the Ticket head 160 → 192 B (`TICKET_VERSION` 2), every Game's Assignment, Table and Seat (`player` + `signer`). The four Games were re-listed for 365 days and their tables moved to generation 2 (Block Burst 12, Hold'em, Trading Duel and Vanguard 4 each, operator `CHbSyR6H…`). App and keeper went to `main` the same day (`b4c7a1c7`, production `tesoro-fc6vu8ixc`).

Fixes after the upgrade:

- 2026-11-05: Block Burst's page read its own Board only when the Board's `player` was the viewing key (`main` `295aeb59`).
- 2026-11-05: Trading Duel's `begin_match` named the Books writable before they existed, and the rollup refused it. `trading_duel` upgraded at slot 518769296 (`4iq8H8UU…`, ELF `f6788e57` = live dump), re-listed, `main` + keeper `b9c0b9a7`. Rollback dump: `~/.cache/tesoro-tmp/duel-deploy/rollback-trading_duel.so`.
- 2026-11-06: entries of more than 16 lines (an Entry Ticket) failed. The app read only the version 1 Ticket head, and the sponsor refused the stage step the seat key signs. App-only fix; checked with a 20-line 500 Block Burst Challenge (Match opened `4dCsPSQQ…`, then cancelled and refunded in full).

After the fixes, one Match per Game settled with one wallet signature per Player (Hold'em, Vanguard, Trading Duel, Block Burst).

## Bundled devnet upgrade (2026-10-26)

Source: `feat/economy-finish-25-10-2026` at `37e0bb57` (programs, crates and bridge identical to the build that produced these hashes). Built on the VPS with `anchor build --no-idl -- --tools-version v1.54` and `cargo build-sbf --tools-version v1.54` for the bridge; every dump of the live program equals its ELF. The deployer wrote and upgraded one program at a time. Rollback dumps: `~/.cache/tesoro-tmp/rollback-2026-10-26/` (`SHA256SUMS`).

| Program | Upgrade slot | Signature | Size (B) | sha256 |
|---|---|---|---|---|
| `tesoro_bridge` (extend +22,000) | 515249536 | `2D7eqcpo…GxNGAiv` | 1,127,208 | `b0ccd969…4787` |
| `tesoro_core` (extend +35,000) | 515249711 | `RTycGPVu…oGz3DWD` | 3,134,192 | `6a78a65d…0955` |
| `block_puzzle` (extend +10,240) | 515249807 | `51fXiaJr…UQSLXAU` | 987,392 | `2611d96e…17c0` |
| `holdem` (extend +10,240) | 515249892 | `XD128XCr…dhegnrw` | 968,600 | `383ae12e…17ae` |
| `vanguard` (extend +10,240) | 515249967 | `4URMh45L…zf9p3uY` | 1,098,592 | `3b511d12…9e19` |
| `trading_duel` | 515250027 | `5Yd87W3b…izHDNBG` | 744,264 | `d5ce2107…85ae` |

`sim_lst` is byte-identical and was not touched. Production Supabase migration `0016_match_source_lines.sql` was applied in one transaction. The keeper was stopped for the window. The old Block Burst Boards (128), Hold'em Holes (52) and Vanguard Armies (22) were closed with the operator key. Full evidence: ticket 24, Comments "2026-10-26 bundled upgrade".

## Source-line event candidate: rollout prerequisites

This section describes a local candidate, not a deployed program upgrade. Account layouts and instruction arguments are unchanged. The candidate emits a versioned `MatchLinesStarted` manifest at settlement/refund start and appends fields to the existing `MatchChunkDone` event. Its old prefix and discriminator remain intact. Each successful credit adds the incoming and outgoing raw 144-byte Lines, original Pot side/index, purpose, recipient and placement. No record is added for a rolled-back credit. Closed retries emit a zero-work chunk without another `MatchSettled`.

The reader accepts the exact historical 66/70-byte event-CPI formats and version 1's `79 + 328 * steps` bytes, with at most 12 steps. It refuses unknown versions, malformed lengths and missing recognized events, keeping the history cursor behind that transaction. The largest event-CPI is 4,015 bytes. A four-world LiteSVM fixture covers 4/5/8/10 Sources, reversed ingestion and Closed retries arriving first. It is not deployed-chain evidence. The unchanged 140,000-CU regression cap passes at 139,500 CU in the largest case; preserve that cap and retest after compiler or settlement changes.

Before any separately authorized activation:

1. Identify every history writer, including keeper and manual backfill jobs. Stop them and drain in-flight database calls; snapshot history, parties, events and ACLs before changing SQL. Migration `0015_match_history_chunks.sql` repairs the one-based chunk counter without changing financial fields. Apply it in one transaction with bounded lock/statement timeouts and verify preservation against the snapshot.
2. Apply additive migration `0016_match_source_lines.sql` and deploy the new finalized-transaction reader to **all** writers before upgrading core. An old writer can store an incomplete first-wins header which later replay cannot enrich. Confirm no old writer/backfill process remains, then resume ingestion. Anonymous/authenticated roles receive no new access; only the existing service role may write raw records.
3. Complete the account-size/delegated-state preflight and review current in-flight Matches. Only a separately authorized core upgrade may activate the new event producer. Matches already settling before that upgrade have no manifest and must remain labelled incomplete.
4. Run a real many-Source Match after activation. Retain transaction signatures, raw events and recipient balances; rebuild an isolated history database from finalized transactions and compare exact fee/party/Source totals. `settlementSourceLines` refuses a complete label until manifest, contiguous steps/chunks, original Pot slots, completion signatures and conservation agree. Its raw stream preserves `u64` values; this does not extend the legacy history tables' signed-bigint range.

Do not backfill invented Source lines from merged Holdings or present-day Redeem Now state. The checked-in raw fixture can be regenerated by setting `TESORO_SOURCE_RECORD_FIXTURE` when running `a_chunk_of_twelve_steps_fits_one_transaction_with_a_lookup_table`; retain the candidate ELF hash beside the fixture.


Testnets only. SimLST is SIMULATED (accelerated yield clock, default 1 month per 10 minutes at 5% APY). `MockEndpoint` stands in for LayerZero until the OApp lands.

## Economy upgrade continuation (2026-10-24)

The native custody migration is live: `NativeCustody` is 327 bytes, and the deployed core equals the tested custody-fix build (sha256 `65827773ca73dbc238f776b6ac32668bc2a14587e52ee44317f91f43c1742cd9`). The previous 178-byte singleton could not deserialize; the Treasury's 143-byte layout was already current.

The replacement SimLST vaults are deployed and wired. Each constructor creates its own immutable `PrizeModule`; both deployed runtimes were compared with the tested artifacts, excluding their constructor-populated immutable slots, and their immutable values were checked separately.

| Network | Vault | PrizeModule | Deployment transaction |
|---|---|---|---|
| Hoodi (560048 / eid 40449) | `0x7A996874B9Ffc35cC36bF154D02a23D16863a087` | `0x56bFe556c1AF56f73146dB472a291f0233b700bB` | `0x463a288d22b6146a1a21cfeb86ff395950e4ef75b286ed07cb21cceac67ca296` |
| HyperEVM testnet (998 / eid 40362) | `0xdD12E37A9C35137Be8a4F871507986dA4671B20B` | `0x8DfcB8dea604f04FDCd918f12E85Ca00510F400B` | `0x935f5e903083dd406f6f74e731c80f2ec65e69ea3eefe9bc1a6d7140ae9f31e9` |

The existing SimLST tokens now name these vaults as minters. Both vaults have a 2-token simulated Treasury and 0.05 native gas tokens for acknowledgements. HyperEVM used big blocks for deployment and returned to small blocks afterwards. The old vaults and their test Positions are retired, without migrating their balances.

Bridge wiring now includes the `VaultRoute` account required by `set_peer_config`. Before wiring a new vault, run `pnpm --dir bridge lz check-wire <eid> <vault> 18 500`: it simulates registration and sends nothing. `wire` defaults to 1,500,000 EVM receive gas for the largest eight-entry batch. Both new routes have their SimLST asset configured, **escrow disabled**, and no EVM escrow keeper. Prize escrow remains a separate activation step after the slashing work is accepted.

Staging fixes found by real Matches:

- Hold'em, Vanguard and Block Burst clients, and all four keeper adapters, recognize an assigned idle table by generation/index/epoch before `begin_match` writes its Match key.
- Fee settlement creates missing checkpoint pages before syncing a Source or sealing its paid Studio tranche. A second Match can otherwise stall with `AccountMissing`; initializing the missing Studio page made the same live transaction succeed.
- ETH/HYPE Advances atomically initialize missing baskets/spills for legacy linked Accounts before crediting Gemas. The oracle pays; the client locates the Advance floor after optional setup instructions.
- Instant Redeem order lists use the server's allowed discriminator/owner query, and discard obsolete lengths when decoding.

Real devnet checks completed: SOL Lock + Advance, zero-SOL admission and settlement across all four Games, private Book/Board/Army reads denied to opponents and outsiders, native Redeem, and an admin-filled Instant Redeem order with its unsold remainder returned. Vanguard's Match used legal Passes to a forfeit; this does not verify its tactical powers. A 100-Gema entry takes 4/6/2 Gemas in fees from the 200-Gema Pot. A Season payout and the founder's two-browser interaction checks remain separate checks.

Cross-chain smoke: both new vaults accepted a 0.1-token test Lock (12-month horizon). HYPE delivered `PositionLocked` to Solana and an Advance succeeded (`587khT5j…yhzMbJt`). Hoodi delivery remained pending at this check; a deployed/wired contract does not prove that route's LayerZero delivery.

Devnet lookup table `HcQqickLYCgnPkkmWZgHFjq5sThNeow19WnLZDwKF3KZ` contains 37 common and QA Source keys. It is configured on Vercel staging Preview and Production as `TESORO_SPONSOR_LOOKUP_TABLES`, and the keeper uses `KEEPER_LOOKUP_TABLES`. New Source books may need extending into the table; a many-source stress settlement has not been proved.

Production must have `NEXT_PUBLIC_HIDDEN_GAMES=vanguard` **before** the main merge builds. Preview/staging leaves it unset. This hides player-facing pages and sponsor access; the game code and art may remain in the deployed files.

## Economy upgrade on devnet (2026-10-23, ticket 24)

From `feat/economy-upgrade-20-10-2026` (tip `c4a6ade5` + `eb707d58`), merged into `staging` (not `main`). Deployer `7zr1j185…qh7M` through `https://rpc.magicblock.app/devnet`, keeper stopped on the VPS first. Previous programs dumped to `~/.cache/tesoro-tmp/rollback-2026-10-23/` (with `SHA256SUMS`). Every upgrade was extended first, written to a buffer, upgraded, and the on-chain bytes compared with the build.

| Program | Upgrade slot | Signature | Size (B) | sha256 |
|---|---|---|---|---|
| `sim_lst` | 514285518 | `4cAzTrJP…Ukox5h` | 401,160 | `37183fd7…9450e1` |
| `trading_duel` | 514285813 | `62gu1JEK…RnPwAwH` | 744,264 | `a19bea9a…7103cc` |
| `holdem` | 514285902 | `4ugASqwr…cgw56` | 959,616 | `39587a4c…c194d6` |
| `block_puzzle` (Block Burst Live) | 514286027 | `TujVM98N…8DMVw` | 981,112 | `c7b886d6…c05` |
| `vanguard` | 514286112 | `gsUxrBth…MNXy` | 1,095,312 | `b7c0a6dd…c91a` |
| `tesoro_bridge` | 514286198 | `tw4qrDye…enHkxT` | 1,107,024 | `43df4c46…286b` |
| `tesoro_core` | 514286411 | `KkSMP8q2…NUgRG` | 3,089,112 | `e6ecffad…a854` |

Extends: core +1,125,752, block_puzzle +347,720, bridge +305,376, holdem +301,400, vanguard +288,600, trading_duel +168,512. Deployer 15.4 SOL before, 75 SOL after the faucet (about 60 SOL dripped by the MagicBlock faucet, 1 SOL per 45 s), 49.3 SOL after the keeper and relayer top-ups. The deployer's extra buffer `3uFcuLdJ…` (3.94 SOL, probably the Dungeons & Moles session) was closed by an early `solana program close --buffers` in the upgrade script: never use `--buffers`, close only the buffer you made.

Setup (`keeper/scripts/economy-setup.ts`, `register-game.ts`, all by the deployer key):

- `set_economy`: Season keeper and fill keeper = the keeper key `9X8L11Be…yVit`, `keeper_fills` off, route 0 = the native custody (prize escrow stays off). `set_tesoro_studio`: the Account of the company wallet `Dqwxcyh7…FX97` (created first, funded 0.1 SOL by the deployer).
- `init_sponsor` (relayer `G7zDD6Kf…cTYP`; per Account 0.2 SOL, total 20 SOL, pages 2 SOL), `set_accounts_cap` 3 SOL, `set_profiles_cap` 1 SOL (all placeholders for the founder). The Sponsor PDA `4F8LcgHk…` holds 5 SOL, the relayer 4.8 SOL.
- The Treasury (143 B) was current. The native custody (178 B) was incorrectly reported as current; it needed the 327-byte migration described above. `init_stores` ran for the platform recipient, the Pool Account and the Treasury Account (they predate baskets).
- Four Games `register_game` (Studio Fee 300 bps, Studio recipient = the company Account = `tesoro_studio`, so their Studio Fee goes to Tesoro's counter) and `list_game` for a year (needs a 1.4M compute limit, now set in `register-game.ts`).
- Per Game `TableConfig`: operator = the keeper key, generation 1, 64 tables (`set_config`; Vanguard `set_table_config`, its `VanguardConfig` stayed).
- No `set_entry_sizes` (the program default is 100 / 500 / 1,000; the Game pages show them).

Wipe: `retire-old-accounts.ts` retired the 23 old Positions (3 tx); `retire_offer` closed the 2 old Offers (the script's Offer phase is stale against ticket 32: it waits for Sources to be gone, so `economy-setup.ts retire-offers` does it). **Not retired:** 23 old `SourceState` (142 B, the new one is 170 B so `retire_source` cannot read them) and the 42 old Holdings that need those Sources gone: they are inert, cost rent only, and the app and keeper lists now skip every account that is not of the current layout (`app/src/lib/chain/account-sizes.ts`: MatchState 776 B, SourceState 170 B, OfferState 174 B). The 167 old Matches stay as unreadable history, one Open old Match and the old Season 2 record are skipped too.

**EVM vaults were blocked on October 23; resolved October 24 above.** The original economy `PositionVaultOApp` was 28,322 B of runtime code and Hoodi refused deployment. The helper split reduced it to 23,409 B; the replacements use the 133-byte report the upgraded bridge expects.

Supabase (the production project the app uses): migrations 0010 to 0014 applied, one transaction each (`match_history`, `match_parties`, `match_events`, `match_end_states`, `sponsor_usage`, `sponsor_hold`, `studio_applications`, `studio_payments`, `queue_presence`). They only add tables.

App: branch `staging` (merge `88db5de9` plus the fixes below), Preview env for branch `staging` gained `TESORO_SPONSOR_MAC_SECRET`; alias `tesoro-staging.vercel.app` set by hand. Keeper: VPS checkout on `staging`, new env `KEEPER_MAX_SOL_PER_HOUR=3`, per Game `KEEPER_<G>_SPONSOR_INIT` 0.1 SOL, `FUEL` 1, `FUEL_INIT` 0.3 SOL, `TABLE_MIN` (Block Burst 20, others 4), `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (Match history). The keeper created each Game's Sponsor and Fuel and the first tables.

Found on the way (fixed on `staging`, commits `526850b4`, `dbf41477`):

- A Season record of the old layout (504 B) made `/api/leaderboard` 502 and would have made the keeper record Season 2 again: both skip it.
- Keeper and app resolved two copies of `@solana/web3.js` (`utf-8-validate` 5 vs 6), so `keyOf`'s `instanceof PublicKey` returned the zero key for a Config key read through the app's Program. Fixed by pinning `utf-8-validate@6.0.6` in the keeper.
- Old Matches ("Invalid bool"), old Sources (offset out of range) broke every `.all()` list.

## Vanguard on devnet (2026-10-19)

Played only on the staging app (branch `staging`) until launch; the app on `main` leaves Vanguard Matches, Requests and Offers out.

- **Program:** `vanguard` `TS3iowavNFV2pMUrHcbmGNC9SW2Vv54i52DqjKebYKH`, 774,712 B, sha256 `6a504a27…`, slot 512819688, sig `cRGf4q1Z…`. Upgrade authority: the deployer.
- **Upgrade 2026-10-22 (Spy beats the 10 both ways, Landmine shows its victim, 4718868):** still `RULES_VERSION` 6 (no Vanguard Match was open, 12 on devnet, checked twice, so no Battle changed rules mid-game). A General of the Army that attacks a Spy now loses; a Landmine that goes off flashes the attacker it killed too. Slot 513748446, sig `67Eh6ffN…`, 806,696 B (fits the account, no extend), sha256 `2ed71aff…` (on-chain bytes compared). Previous program at `~/.cache/tesoro-tmp/rollback-2026-10-22/vanguard-before-spy-rule.so`. Checked by the shared recordings, LiteSVM, and on devnet in QA Match 3585280238137 (qsA vs qsB, script `~/.cache/tesoro-tmp/vg-powers-08/vg-rules.mts`): the US 10 attacked the Italian Spy and lost (Spy stayed hidden, the 10 shown to Italy); a US Recon attacked a dug-in Major and died with `flash` [Recon, Landmine] (Recon shown to Italy as 2, the Landmine face up); the keeper closed and finalized it, Armies and Secret wiped.
- **Upgrade 2026-10-22 (powers, `RULES_VERSION` 6, 801e42f):** a power per rank, Pass, sealed Dig in and switch; v5 Battles wind down to a full refund. No Vanguard Match was open (9 on devnet, all settled or refunded, checked twice). `solana program extend` +32,000 B, then slot 513710077, sig `2Ud5ezes…`, 806,504 B, sha256 `eb4ce521…` (on-chain bytes compared). Previous program at `~/.cache/tesoro-tmp/rollback-2026-10-22/vanguard-before-powers.so` (sha256 `1c96bfb0…`). Staging 2bcc187, VPS keeper on it. QA Matches 3585262584381 and 3585263451521 (qsA vs qsB, script `~/.cache/tesoro-tmp/vg-powers-08/`): every power on devnet; the opponent's and an outsider's tokens read no Army and no Secret; a face-down Dig in and a Pass look the same (`pass`, `turn`, 14-byte instruction); after the keeper's `close_match` + `finalize` the base-layer Armies and Secret are wiped and the end mask names exactly the changed pieces (3 and 43 the dug-in Majors, 54 the switched US 10); the core Match settled. The first QA Match found a client bug: `resolve` takes no arguments, so a Player's second resolve under the 20 s cached rollup blockhash was byte-identical to the first, reused its signature and did nothing, leaving the action for the keeper (~23 s later). Fixed in the chain client (it never sends the same bytes twice under one hash).
- **Upgrade 2026-10-21 (10 s turns, a285554):** `TURN_SECS` 5 -> 10, `RULES_VERSION` 5. Each Battle stores its clock at creation, so Matches created before keep 5 s; the app times the ring and timeout claims from the Battle. Slot 513502456, sig `4VVoHHNj…`, 774,352 B, sha256 `eb598e45…` (on-chain bytes compared). Previous program at `~/.cache/tesoro-tmp/rollback-2026-10-21/vanguard-before-turn10.so`. VPS keeper on a285554. A real QA Match (3585162198649, qsA vs qsB) reached live in 18 s with `turn_secs` 10, `rules_version` 5, first deadline start + 21 s, each Player reading only their own Army.
- **Upgrade 2026-10-21 (`init_permissions` fix, d31878b):** the Secret and both Armies are writable in `init_permissions`. Before this the rollup refused the step with `PrivilegeEscalation`, so no Match could start. Slot 513466509, sig `5AC3PXeJ…`, 774,352 B, sha256 `d446f7fa…` (on-chain bytes compared). The previous program is kept at `~/.cache/tesoro-tmp/rollback-2026-10-21/vanguard-prev.so`. A real QA Match (3585146036139) reached live in 14 s with each Player reading only their own Army, then the keeper played it out by timeouts: `close_match` 09:01:24Z, `finalize` 09:01:46Z.
- **Config:** `keeper/scripts/vanguard-config.ts`: TEE `MTEWGuqx…`, VRF queue `5hBR571x…` (sig `4BgTpKYc…`).
- **TEE whitelist:** `whitelist-tee.ts` (sig `m4HE1feP…`).
- **Registered in tesoro_core:** `register-game.ts <id> 300`, authority `ApLcUhNF…`, Studio recipient = Platform recipient (sig `3Z91BCcK…`).
- **Keeper:** the VPS keeper runs the `staging` branch until launch (its Vanguard job settles, claims, deals and refunds Battles). It drops email events the live app refuses as malformed (Vanguard ones), so the other Games' emails still go out.
- **Launch:** merge `staging` into `main` (Vanguard joins Play first), then put the VPS keeper back on `main`.

## ETH/HYPE on the computed model: new vaults + bridge (2026-10-19)

Yield-by-math tickets 08, 09 and the ETH half of 06 (ADR 0010). The keeper no longer sends `reportYield`; Redeem, Instant Redeem and Unlock ask for a Yield Report (the relayer sends it in test mode) and wait until it is applied. The Yield Report is 101 bytes (`cumulative | treasuryBalance | instantPaid | reportTime`); `BridgePosition` is 212 bytes and `VaultTreasury` 101 (audit B-2 fixed, see `docs/cross-chain.md`). The 2026-10-12 vaults (`0x191700BA…` Hoodi, `0x61B46f64…` HyperEVM) are abandoned with their Positions (their Solana records were retired with the SOL reset).

| Item | Tx |
|---|---|
| `tesoro_bridge` upgrade (799,624-byte .so, sha256 `7ad914aa…a37a`, no extend; previous program dumped to `~/.cache/tesoro-tmp/rollback-2026-10-19/tesoro_bridge-prev.so`, sha256 `954deafa…`) | `3apt9zuB…StUcmLrdk` (slot 512720632), bytes verified with `solana program dump` + `cmp` |

| Item | Hoodi (560048) | HyperEVM (998) |
|---|---|---|
| `PositionVaultOApp` (SimLST, SIMULATED) | `0xd545886F5CC70A6F9fa69D104e8f438e3a0F48Dc`, deploy `0x8fe150177bf59bfb3ea0cb2906db877a708a232c5dab380be49b16de6dd79cb2` | `0xfBc91D795d12Df73Cadc1fE217F587cC0484eD23`, deploy `0xdf94fbe7448fa60e25f78955b0151bed747b14a504e4833179f87d9875a938a2` (big blocks on, then off) |
| `SimLST.setMinter(vault)` | `0x878a99e97486c5b611aa8d900e9fcab35eea7fbbcbac7b9e4ae6e706eb774ea7` | `0x9a8475b9ee8565f9dab8a800a305490f9280272d7f3c3406dffaa5bf4e6d1cd1` |
| `setPeer(40168, Store)` | `0x77c77f46af00ddc6ea0b49ea8f5a2b5e6bc394e91c6d6ad1d902e80f4b8a8bfc` | `0xfe2cd44f33a269b4b8deb130a2a142836926411212179185dd2f84334df66169` |
| Solana `set_peer_config` (VaultTreasury) | `67TL7K7d…X8A34v` (`DBmVdLhsJmZRy2o3VgvUA6kexbi5RPfq71zfzgFy7vk1`) | `2AqfiGZx…kHiQHqAv` (`8ijS8CAYn1vfT2Me9nMyRhaTiPGnXbxb9My9AjapogD4`) |
| Solana `endpoint_init_oapp_pathway` | `KQ9ux9K3…1cWVvLx` | `54txRVEz…9hrtRvS` |
| `fundTreasury` | 2 simETH `0x98347d579a493b2332cec5167429ffa7b78edc1acf9b3b7edf19fe620a2dc686` | 11 simHYPE `0x31436446b9ad3b865ed0bb7fc3ddbf2dc7f735b91257d37637f128258ed91a59` |

Smoke (QA wallet `qeF`, Account `Ano1nkrs…tRR`, EVM `0xBC1075C5…3e60`; the app's own flow code against a local `next dev` for the relay steps):

| Check | Result |
|---|---|
| HyperEVM open | Position 1, 1 simHYPE, 1 month: `openPosition` `0x8edff827d785d7cc2f888be8b54222eb8a4e423d46fca7c9cc1665f581039020`, PositionLocked delivered in under a minute, `apply_locked`, Advance 26 Gemas `3npigMHm…kzDdEMHQ` |
| HyperEVM Unlock, two-step | 12 min after open: Unlock asked the relayer for a Yield Report; applied on Solana 53 s later (Debt 0, `yield_cumulative` 3.933e15, mirror balance 11.00098 simHYPE, `report_time` set); a repeat request inside 60 s was refused and waited; `unlock` `2RVexpiP…bumAM5d`, `send_unlock` `29vfLwVg…S44dCm`; vault Position unlocked 1 min 43 s later |
| Hoodi open | Position 1, 1 simETH: `openPosition` `0x9cdacc378e84b069527358ef99bff1e68bb61e8f34068c4a0c13e3c5b5af7651` (PacketSent, DVN `0xa78A78a1…feC2` paid). **Not delivered**: after 35 min LayerZero Scan has not indexed it and the Solana endpoint has no payload hash (inbound nonce 0) for the pathway, while HyperEVM delivered both its messages in the same window. Same DVN and executor as the 2026-10-14 messages that delivered. The keeper applies the Lock when it lands; the Advance and Unlock on Hoodi are still to run. |

Not exercised live: Redeem and Instant Redeem of ETH/HYPE-Sourced Gemas (they need won Gemas from a Match); covered by the bridge LiteSVM tests, the vault forge tests and the app unit tests.

## Devnet upgrade: mainnet-launch + yield by math (2026-10-19)

Ran the hand-off below, from main `f37314d` (PR #3, tree equal to `cf42cc7`). Deployer `7zr1j185…qh7M` via `https://rpc.magicblock.app/devnet`. Before it: Season 2 recorded and all 4 ranks paid on the old program (the keeper fix `e17b783` was needed first: `import * as anchor` has no `BN` in the keeper's ES modules). No Open or Active Match; keeper stopped 03:36 UTC.

| Step | Result |
|---|---|
| `tesoro_core` extend +620,000 B (1,963,360 B ProgramData) | done |
| `tesoro_core` upgrade (1,941,224 B, sha256 `285727b4…`) | slot 512664538, `5zYZGMzS…zHfgrpneKh3u` |
| `sim_lst`, `block_puzzle`, `holdem`, `trading_duel` upgrades (no extends) | slots 512665257, 512665317, 512665376, 512665428; on-chain bytes equal the build; no buffers left |
| `retire-old-accounts.ts --send` | 126 tx, 0 failed; 501.36 simSOL back to 47 owners; Gemas 0 in 0 Holdings |
| `init_native_custody` (custody `8yFRpPb9…Lzo4`, vault `GvBQr6MC…G5KA`) | `2gVpCdh5…Uew6SPVj3gU` |
| `init_treasury` Yield Fee 2,000, Instant Redeem Fee 2,500 bps (vault kept 19.35 simSOL) | `4beXZb7V…uamF6XKxvb2BY` |
| `set_treasury_company` `Dqwxcyh7euNM7YVsEMZwoZaVmuKntxLVdAjAvg72FX97` (devnet only; mainnet sets its own) | `62dYFM6Y…L5EZSn9rfYT` |
| `sim_lst` yield authority | unchanged, tesoro_core `["yield"]` `C9zdFERG…CuSAf` (set 2026-10-03) |
| App: main `f37314d` (Vercel prod) | 16 routes 200 |
| Keeper: VPS on `f37314d` | 141 tests, passes OK |

Smoke (QA wallet `EnCcBrdM…ChArg`): `openPositionWithAdvance` 2 simSOL, 1 month: Position `DjM63REb…wRDS`, 387 Gemas (`2HFmiVAU…VDds89`); Debt fell by the clock with no crank and reached 0 at 04:03 UTC (10 min); `unlock` `2DUgbdq8…zYZ9j` returned 2 simSOL + 0.00099 simSOL free yield. Not run here: a real Match, Instant Redeem, Treasury withdrawal, Limits (Vanguard's session runs Match checks next). Deployer 22.58 SOL after.

## Mainnet-launch branch: devnet upgrade (hand-off, 2026-10-15)

**Ran on 2026-10-19 (record above). Agents do not run any of it: no upgrade, no extend, no admin call, no migration, no env change, no deploy.** Source: branch `ml/40-reconcile-with-yield-by-math` (the mainnet-launch branch merged with main's computed-yield model, ADR 0010, and with `feat/ybm-05-app-keeper-no-crank-15-10-2026`; ticket 40), all suites green on it (see Checks). Updated 2026-10-16: the sizes, account lists and admin calls below are for the reconciled branch. Deployer / upgrade authority and `tesoro_core` admin: `7zr1j185zT8r6jcysC4LyrdSEJ13Up3xq4TFu6KQqh7M` via `https://rpc.magicblock.app/devnet`.

### Read this first (risks)

1. **Main's yield-by-math upgrade ships in the same upgrade.** This branch contains ADR 0010 (native Positions by math, Treasury withdraw) and the app/keeper of `feat/ybm-05`. It is a **fresh start** for Solana Positions: the shared native custody (`init_native_custody`), `sim_lst` with `set_yield_authority`, the Treasury `company` wallet and the reset of Positions, Gemas, the Pool, Backings and Offers all apply as described in `docs/yield-model.md` (Migration) and `docs/tesoro-core.md`. Not before the Season 2 payout (2026-10-19 00:00 UTC). The ETH/HYPE vaults are redeployed at new addresses (main's formula vault; ybm-06/09 app and keeper side is not on this branch yet). The real-token SOL path is NOT in this upgrade (ticket 41); `set_sol_source`, `set_token_apy` and the stake-pool instructions no longer exist.
2. **The app and the programs must change together.** After the `tesoro_core` upgrade the OLD app fails on `create_account`, every Match entry, every Request/Offer, `take_advance`, `take_native_advance`, `extend_native_advance`, `record_season` and `pay_season_rank` (new required accounts). The NEW app fails before it. A push to `origin/main` deploys production by itself, so prepare the app (merge ready, or a clean-worktree `vercel deploy --prod`) and ship it within minutes of the core upgrade. Stop the keeper before the upgrade and restart it on the new commit right after.
3. **Block Puzzle Boards grew** (`Board` 597 to 845 bytes: `start_slot`, `move_slots`). A Board created before the `block_puzzle` upgrade no longer deserializes. Upgrade `block_puzzle` only when no Block Puzzle Match is in flight (drain first, below). Boards of long-settled Matches also become undecodable; nothing in the keeper reads them, but check the Continue / history cards in the smoke run.
4. **`pay_season_rank` cannot pay a Season recorded before the upgrade** (it needs the new `season_window` account, created by `record_season`). As of 2026-10-15 no `Season` account exists on devnet (Seasons 1 to 3 PDAs all absent) and Season 2 ends 2026-10-19 00:00 UTC, so upgrade before then. If a Season has been recorded by then, finish paying every rank first. After the upgrade a Season pays 48 h after its record (so Season 2 pays about 2026-10-21 00:00 UTC, not 10-19). The window also lets the admin `void_season_rank`.
5. **The bridge is NOT upgraded**, but its tests were stale: see Checks (2 pre-existing failures).
6. The on-chain Config is 937 bytes (before `entry_sizes`). The new struct reads it fine (checked in LiteSVM at 937 bytes: default 500 / 1,000 / 2,500 apply), and nothing needs a realloc until someone calls `set_entry_sizes`.

### Program sizes and extends (read-only query, 2026-10-15)

Capacity of an on-chain program = ProgramData length minus its 45-byte header. Built with `pnpm build:programs` (platform tools v1.54).

| Program | Id | New `.so` (bytes) | On-chain ProgramData length | Capacity | Extend needed | Upgrade? |
|---|---|---|---|---|---|---|
| `tesoro_core` | `AR9c426k…TAckh` | 1,941,224 (with the retire instructions, ticket 11; 1,862,648 without) | 1,343,360 | 1,343,315 | **+597,909 minimum: run `solana program extend AR9c426k5531GhYNSvQAz3YhpBvCc5x22YaKCesTAckh 620000`** (about 22 KB of headroom for a last fix) (re-check the live ProgramData length and rebuild first: the size above is from the 2026-10-18 build; if one extend of that size is refused, repeat with smaller steps) | yes |
| `block_puzzle` | `5WVV5k7Z…Vdo7dj` | 620,648 | 633,392 | 633,347 | none (12,699 spare) | yes |
| `holdem` | `CjhY1Wkw…jVusbE` | 654,896 | 658,216 | 658,171 | none (3,275 spare) | yes (one-line CPI change) |
| `trading_duel` | `CNETsX9G…BfAYyj` | 528,736 | 575,752 | 575,707 | none | yes (one-line CPI change) |
| `tesoro_bridge` | `5bzDVZKa…vBfdwvTQ` | 797,920 | 801,648 | 801,603 | none | **no** (source unchanged; only its test file changed; its four CPIs into `tesoro_core` keep their account lists) |
| `sim_lst` | `WgcM5Ges…VqD4F` | 401,160 | 404,864 | 404,819 | none | **yes** (main's `mint_yield` / yield authority; serialize with the core upgrade) |

Rent (6,960 lamports per byte incl. the 128-byte header; buffers are refunded to the deployer when the upgrade lands): extend `tesoro_core` +620,000 B = about 4.3 SOL (kept); buffers: `tesoro_core` about 13.5 SOL (1,941,224 B), `block_puzzle` about 4.32, `holdem` about 4.56, `trading_duel` about 3.68. Upgrade one at a time and the peak need is about 4.3 + 13.5 = 17.8 SOL for `tesoro_core`, so check `solana balance` first and borrow from the relayer if short. The deployer held 18.11 SOL on 2026-10-14; the Dungeons & Moles session shares this key: `pgrep -A -fa "solana program"` before starting, and borrow from the relayer (repay it first) if short. Reclaim leftover buffers afterwards (`solana program close --buffers`).

The rebuilt `tesoro_bridge.so` differs byte for byte from the deployed one (the build environment differs); that is not a reason to upgrade.

### Upgrade order, and why

0. **Before anything.** Merge main and re-verify (risk 1). `export TMPDIR=$HOME/.cache/tesoro-tmp`; build from the merged commit with `pnpm build:programs`; refresh `app/src/lib/chain/idl/*.json` from `target/idl` (they equal the build today: `cmp` clean for `tesoro_core`, `block_puzzle`, `holdem`, `trading_duel`). Check `solana balance`. Check no Season is recorded and unpaid (risk 4). Prepare the keeper commit and the app deploy so steps 3 to 5 follow within minutes.
1. **Drain Block Puzzle.** Stop new entries (tell testers; Play cannot be paused), then wait until no `block_puzzle` Match is Open or Active: an Open Block Puzzle Match waits in the Queue until it is joined or refunded, and Active Matches settle through the keeper. Confirm in the keeper log that the `blockpuzzle` job has nothing pending and `curl -s 127.0.0.1:8787/healthz` on the VPS shows `commitsPending` 0. (`getProgramAccounts` hangs on this RPC; use the keeper log or the Matches list in the app.) Also settle or refund any in-flight Hold'em and Trading Duel Match so nothing is mid-flight through the core change.
2. **Stop the keeper** (`ssh vps`, `systemctl --user stop tesoro-keeper`). It must not crank while the account lists change underneath it.
3. **`tesoro_core` first.** `solana program extend` (+256,000), then `solana program write-buffer` + `solana program deploy --program-id <deploy-keys>/tesoro_core-keypair.json` (or `upgrade`) as in earlier upgrades. Why first: `block_puzzle`'s `open_session` now CPIs `extend_match_deadline` (24 h Queue window) and the games' settle / refund CPIs build the new `refund_match` list (`opener_protections`); the new games against the old core would fail, whereas the old games against the new core keep working for a moment (optional trailing accounts), so this order never leaves a gap in the other direction.
4. **`block_puzzle`** (only after the drain in step 1; its Board layout is incompatible with live Boards), then **`holdem`**, then **`trading_duel`**, each its own write-buffer + upgrade. No extends.
5. **Retire the old accounts** (section below), right after the `tesoro_core` upgrade and before the app deploy. It needs the new program, and the new app must not run against the old Positions.
6. **Admin calls** (next section), then the **app** deploy and the **keeper** restart on the new commit, together. Smoke checks last.

### Changed account lists (clients must send these; hand-built instructions too)

`tesoro_core`, new required accounts (names as in the IDL; all PDA `["protections", account]` unless noted; an unset Protections address may be empty, nothing is created by the Match flows):
- `create_account`: `+ invite_gate` (PDA `["invite_gate"]`, before `system_program`; a missing account means the gate is off).
- `open_match`: `+ protections`. `open_match_backed`: `+ protections`, `+ backer_protections`. `join_match`: `+ protections`, `+ opener_protections`. `join_match_backed`: `+ protections`, `+ backer_protections`, `+ opener_protections`. `refund_match`: `+ opener_protections` (optional: pass nothing for none).
- `create_request`, `create_offer`, `accept_directed`, `apply_offer`: `+ protections`. `accept_applicant`: `+ player_protections`. `expire_offer`: `+ backer_protections` (optional).
- `take_advance`: `+ protections`. `take_native_advance`: `+ protections` (after `owner_account`); its list is otherwise main's (`price_feed, pool, prev_source (optional), source, holding`). `extend_native_advance`: `+ protections` (after `owner_account`; otherwise main's `pool` instead of `treasury`). `take_advance` also needs its **first remaining account** to be the asset's `OnchainPrice` address (`["onchain_price", source_asset]`), which must not exist (an existing one means the Advance must use the Pyth path, `OnchainPriceRequired`); on devnet no `OnchainPrice` exists, so the address is passed empty.
- `record_season` and `pay_season_rank`: `+ season_window` (`["season_window", number u32 LE]`; created by `record_season`).
- `redeem`, `unlock`, `instant_redeem`, `redeem_treasury`, `open_native_position`, `return_own`: main's lists (ADR 0010: shared custody and vault, yield authority accounts in the remaining accounts); see `docs/tesoro-core.md`. `sweep_native_surplus`, `accrue_native_yield` and `migrate_native_custody` no longer exist.
- New instructions: `set_entry_sizes`, `set_entry_limit`, `set_break`, `set_self_exclusion`, `clear_request`, `set_invite_gate`, `void_season_rank`, `set_onchain_price`, `take_advance_onchain`, `take_native_advance_onchain` (accounts: `owner_authority, owner_account, protections, position, onchain_price, price_feed, pool, prev_source (optional), source, holding, system_program`), plus main's `init_native_custody`, `set_treasury_company`, `withdraw_treasury`. New events: `BreakSet`, `EntryLimitSet`, `SelfExclusionSet`, `SeasonRankVoided`, `OnchainPriceSet`, `TreasuryWithdrawn`.
- **`MatchWon` grew by 32 bytes** (`loser`, appended). Decoders that read an exact length fail; the new app and keeper read it. Restart the keeper with the upgrade.
- `Config` gained `entry_sizes` (`[u64; 4]`, 32 bytes, appended; see risk 6).

`block_puzzle`: `open_session` gains `authority`, `config`, `tesoro_core_program`; `Board` gains `start_slot` and `move_slots` (597 to 845 bytes). `holdem` and `trading_duel`: no list change visible to clients (their `refund_match` CPI passes `opener_protections: None`).

Idls: `idl/` copies in `app/src/lib/chain/idl/` (`tesoro_core`, `block_puzzle`, `holdem`, `trading_duel`) were refreshed from the build and equal `target/idl`. `sim_lst` has no app copy.

### Legacy account retirement (devnet is disposable)

Admin-only raw-byte retirement closes legacy test accounts and returns their rent to the admin (`Config.admin`). Each instruction checks program ownership, discriminator and the exact historical length; nothing it reads is migrated, and a current-length account is never closable:

* `retire_source`: 142 B Source (canonical address and bump, Position gone). Counters are ignored.
* `retire_holding`: 90 B Holding (canonical address and bump, its Source gone). Its Gemas are not preserved.
* `retire_legacy_account { kind: Match | Season }`: Match of 435 or 915 B, Season of 504 B. Delegated Matches are owned by the delegation program and refused.
* Older instructions unchanged: custody, Position (shorter than current), Offer, Request, Treasury.

The three table Games close their pre-table per-Match records with `retire_legacy_account` (operator = `TableConfig.operator`, rent to the operator; owner, discriminator and exact length only, no field read): Block Burst `Board` (605 and 853 B), Hold'em `Hole` (76 and 80 B), Vanguard `Army` (144 B). The lengths are `LEGACY_*_LENGTHS` in each program's `state.rs`; the guard reads them through the Rust probe as retire-only, and a compile-time assert keeps them different from the current layout. A record delegated to a rollup is owned by the delegation program and is refused. Other leftovers of the Games (unknown discriminators, Books, Battles that decode) are skipped by the guard and stay. Dry run: `scripts/retire-old-accounts.ts --games`; send: `--games --send --keypair <operator file>` (a Game whose operator is another key is skipped). Tests: `cargo test -p block_puzzle -p holdem -p vanguard --test legacy_retirement` (copied devnet bytes).

Script, dry run by default: `pnpm --filter @tesoro/keeper exec tsx scripts/retire-old-accounts.ts` prints the inventory and the plan (a read, no key); `--send --keypair <admin>` sends it in phases (Positions, Matches, Seasons first, then Sources, then Holdings). Run `cargo test -p tesoro_core --test legacy_retirement --test retire` after rebuilding the SBF. Any live retirement, extension or upgrade needs separate authority.

### Core program capacity for the bundled upgrade

`solana program extend <tesoro_core id> <bytes>` must be sent before the upgrade when the new ELF is longer than the live ProgramData. Live capacity (ticket 39 report) is 3,099,352 B of ELF; extend by the new ELF length minus that. Measure with `stat -c %s target/deploy/tesoro_core.so` of the exact bundled build. Figures (2026-10-26):

| Build | ELF bytes | `solana program extend` bytes (over 3,099,352) |
|---|---|---|
| This branch (eco/39r on 4374903a, legacy retire instructions only) | 3,110,248 | 10,896 |
| Earlier candidate 397c24a9 (ticket 39 report) | 3,119,320 | 19,968 |

The bundled upgrade also carries other tickets (units fix, 42), so rebuild the bundle and recompute: extend = ELF length - 3,099,352, plus a margin (extend 25,000 B and the cost is ~0.18 SOL of rent). Extend first, then write the buffer and upgrade; the deployer needs the rent for both.

### Historical reset procedure (ticket 11, 2026-10-18; not a current cleanup plan)

The following inventory and procedure are retained as historical evidence of the 2026-10-18 reset.

Why: the new `PositionState` (193 B, was 159) and `Treasury` (143 B, was 103) cannot read the accounts already on chain, and the old per-Position `NativeCustody` (210 B, `["native", position]`) is not the new singleton (178 B, `["native"]`). Only `tesoro_core` can close its accounts, so the upgrade adds seven admin-only instructions (`programs/tesoro_core/src/instructions/retire.rs`): `retire_native_custody`, `retire_position`, `retire_source`, `retire_holding`, `retire_offer`, `retire_request`, `retire_treasury`. Signer = `Config.admin` (the deployer key); rent goes to the admin. Each refuses anything not provably of the old world, by raw bytes (old layouts are never deserialized as new types):

- Position, old custody, Treasury, Offer: shorter than the current layout. A current-size account is never closable.
- Old custody: the simSOL in its vault `["native_vault", position]` goes to the owner's simSOL associated token account (`owner_authority` recorded in the custody), then vault and custody close. The custody PDA and canonical bump are re-derived from its Position key. **No simSOL account yet:** the instruction creates it, admin pays the rent (about 0.002 SOL each); skipping would strand the owner's simSOL.
- Source: its Position address is gone or old-sized. Holding: its Source is gone; its Gemas leave the Account's `own`/`won` totals (and reserved), so Accounts keep mirroring their Holdings and end at zero.
- Offer of the current size: it reserves from at least one Source and every one is gone (one remaining account per line). Request: opened before the reset (`expires_at` before 2026-10-20 00:00 UTC, `RETIRE_REQUESTS_BEFORE`) and past `expires_at` + 24 h (dead in every status; Requests hold no money). A Request of the new world is never closable, so the admin cannot collect players' rent on mainnet.
- Treasury: only the old 103-byte account closes. Its simSOL vault and its Account keep address and balance (the vault authority is the Treasury PDA, which `init_treasury` recreates at the same address), so `fund-treasury.ts --instant-bps 2500 --no-fund` right after is the new Treasury.
- Kept: Profiles, Matches (settled history), game accounts, ExtendLimit, Protections, Config, the Leaderboard Pool Account (its Holdings retire like any other).

Devnet inventory (2026-10-18, 881 `tesoro_core` accounts): 133 Positions (159 B: 94 SOL, 26 ETH, 13 HYPE), 58 old custodies and vaults (501.36 simSOL over 47 owners, all with a simSOL account), 139 Sources, 256 Holdings (1,093,608 Gemas, equal to the Account totals), 23 Offers (7 old-sized, 16 current), 28 expired Requests, the 103-byte Treasury (vault 19.35 simSOL). 124 Matches (settled/refunded history kept) and 2 Active Matches (`2n1W2PgT…` is old-sized and cannot be refunded after the upgrade).

Run (admin key, the script refuses any other; never while a Match is Open or Active):

1. Before the upgrade: settle or refund the two Active Matches (`refund_match` is open to anyone after 1 h; the old-sized one only works on the old program). The script lists them.
2. After the upgrade: `pnpm --filter @tesoro/keeper exec tsx scripts/retire-old-accounts.ts --dry-run` (default; reads `https://api.devnet.solana.com`, sends nothing; prints inventory, phases, first transactions, simSOL returned).
3. `pnpm --filter @tesoro/keeper exec tsx scripts/retire-old-accounts.ts --send --keypair ~/.config/solana/dev-2026-10.json` (sends through `https://rpc.magicblock.app/devnet`). Four phases, each re-reads the chain: (1) custodies, Positions, Treasury, old-sized Offers, expired Requests; (2) Sources; (3) Holdings; (4) current-size Offers. About 125 transactions. Idempotent: re-run until it prints nothing to retire. Fees about 0.6 SOL, rent back to the admin about 0.9 SOL.
4. Check the summary: `Gemas: 0 in 0 Holdings, 0 in Account totals`, no custody left. Then `init_native_custody`, `fund-treasury.ts`, `set_treasury_company`, the rest of the admin calls.

The app and keeper also skip an old-sized Position while any is left (`app/src/lib/chain/position-size.ts`; the keeper lists use `dataSize`), so a stray account never breaks a whole read.

### Admin and init calls after the upgrade (devnet, test mode)

Test mode needs almost nothing, by design:

- **Entry sizes:** none. Unset means the default ladder, which the test cluster mirrors (500 / 1,000 / 2,500 at this upgrade; 100 / 500 / 1,000 from the economy upgrade). A call that differs from `cluster-settings.ts` breaks entry in the app.
- **Invite gate:** none. No `InviteGate` account means off; test mode has no Invites. Do not call `set_invite_gate`.
- **On-chain price mapping:** none. Do not call `set_onchain_price` on devnet: it would force Advances of that asset onto the Pyth path. The keeper keeps publishing `set_price`.
- **Treasury Instant Redeem Fee to 2,500 bps (75% paid): REQUIRED.** The devnet `Treasury` still reads Yield Fee 2,000 and Instant Redeem Fee **3,500** bps (read 2026-10-15), while the app, the deck and `DEFAULT_INSTANT_FEE_BPS` say 2,500. Run, from the repo root after the `tesoro_core` upgrade (admin key `~/.config/solana/dev-2026-10.json`):
  `pnpm --filter @tesoro/keeper exec tsx scripts/fund-treasury.ts --instant-bps 2500 --no-fund --dry-run`, read the output, then the same without `--dry-run`. (`--no-fund` skips the 10 simSOL top-up; drop it only if the Treasury vault needs funding.)
- Main's own steps for the fresh start (`init_native_custody`, `set_yield_authority`, `set_treasury_company`, closing the old Positions) are in `docs/yield-model.md` and `docs/tesoro-core.md`. Nothing to run for the Leaderboard (`init-leaderboard` already ran) or `register_game` (the three Games keep their registration; Studio Fee 300 bps).

### Supabase migrations (test host project `tesoro-waitlist`; run in order, each once)

`app/supabase/migrations/`: `0001_waitlist.sql` is already applied. Apply, in the SQL editor or `supabase db push`:
1. `0002_notify.sql`: `notify_settings`, `notify_events` (email notifications; RLS on, server only).
2. `0003_invites.sql`: `invites` (hashed Invite codes).
3. `0004_invite_sent_at.sql`: `invites.sent_at` (needed before the first Invite send).
4. `0005_age_confirmations.sql`: `age_confirmations` (the 18+ question at a first purchase or entry; the app route and the sponsor need it).

Apply these BEFORE the app deploy (the age route and notify routes read them at once).

### Env vars

App (Vercel project `tesoro`, Production; names and shapes in `docs/environments.md`). Test mode is the default, so none is required to boot (big-prize claims need the cluster named, below); set what the smoke checks need:
- `NEXT_PUBLIC_SITE_URL=https://www.playtesoro.com` (explicit; already set).
- Emails: `RESEND_API_KEY`, `NOTIFY_FROM`, `NOTIFY_SECRET` (32+ random bytes; the same value on the keeper), `ALERT_EMAILS` (founder addresses for keeper alerts).
- `ADMIN_WALLETS` (base58, comma separated; the `/admin/review` suspicious-play page refuses everyone while empty).
- Waitlist CAPTCHA: `NEXT_PUBLIC_TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` (enforced only when both are set).
- `TESORO_CLUSTER=test` and `NEXT_PUBLIC_TESORO_CLUSTER=test`: a production build prepares and signs big-prize claims only with its cluster named.
- Do NOT set `INVITE_SECRET_KEY`, `NEXT_PUBLIC_WSTETH_VAULT` and the other mainnet vars on the test project. Leave `NEXT_PUBLIC_DEV_WALLET` unset on production.

Keeper (VPS, `~/.config/tesoro-keeper.env`, mode 600; all optional for test mode):
- `NOTIFY_URL=https://www.playtesoro.com/api/notify/` (trailing slash) and `NOTIFY_SECRET` equal to the app's, for the keeper alerts (Players are never emailed).
- Alerts: `ALERT_EMAILS` lives on the app; the keeper only needs `NOTIFY_URL` / `NOTIFY_SECRET`. Optional thresholds: `ALERT_MIN_SOL_KEEPER|ORACLE|RELAYER`, `ALERT_MIN_ETH_*`, `ALERT_MIN_HYPE_*`, `ALERT_COMMIT_PENDING_SECS`, `ALERT_JOB_FAILS`, `ALERT_JOB_STALE_SECS`, `ALERT_REMINDER_SECS`, and the addresses `ALERT_ORACLE_SOL_ADDRESS`, `ALERT_RELAYER_SOL_ADDRESS` to watch those balances.
- Unchanged and still required: `KEEPER_SECRET_KEY` / `KEEPER_ORACLE_SECRET_KEY` (or the key files), `KEEPER_EVM_*`, `KEEPER_HEALTH_HOST`.

### Keeper restart on the VPS

After the program and admin steps: `ssh vps`; in `~/tesoro/repo`: `git fetch && git checkout -B main origin/main` (or the merged integration commit), `pnpm install --frozen-lockfile`, `pnpm --filter @tesoro/keeper test` and `typecheck`, edit `~/.config/tesoro-keeper.env` for the new variables, then `systemctl --user restart tesoro-keeper`, `journalctl --user -u tesoro-keeper -f -o cat` and `curl -s 127.0.0.1:8787/healthz`. New jobs to see in the log: `away` (cleans up Matches, Requests, Offers of Players on a Break), `alerts` (if `NOTIFY_*` is set), the notify events pass. The `season` job now records at Season end and pays only unpaid, unvoided ranks 48 h after the on-chain record. Exactly one keeper must run (the laptop loop stays stopped).

### Smoke checks after (devnet, a fresh and an existing QA wallet)

1. Existing Account: Play loads, the Vault shows Positions and Gemas (existing simSOL Positions keep working).
2. Open a Match (Block Puzzle, then Hold'em, then Trading Duel): the entry offers 500 / 1,000 / 2,500; open, a second wallet joins, play, settle. A first purchase or entry asks the 18+ question once (needs migration 0005). The Pool gains the Leaderboard Fee; `MatchWon` decodes (keeper log, no decode error). Block Puzzle: an unjoined Match stays in the Queue for 24 h (Open Matches show the longer wait); a move log records slot offsets.
3. Delayed status: a Match whose Game result has not landed shows the Delayed status instead of a spinner.
4. Limits sheet: set an Entry Limit; a Match above it is refused; start a Break (1 day) and check entries, Requests, Offers are blocked, Redeem and Unlock still work, and the keeper `away` job withdraws the Player's open items.
5. Advance: take an Advance (SOL: `take_native_advance`; and an EVM-Sourced `take_advance` if a Hoodi Position exists) with the new lists; Extend on an open Advance.
6. Instant Redeem pays 75% (Treasury now at 2,500 bps).
7. Season: on 2026-10-19 00:00 UTC the keeper records Season 2 and creates `season_window`; the Leaderboard shows "paying out <date>" 48 h later; `pay_season_rank` before then fails with `PayoutWindowOpen`. Optionally `void_season_rank` a test rank inside the window.
8. Players get no email. The keeper alert test (stop a job or set `ALERT_JOB_FAILS=1`) mails `ALERT_EMAILS`.
9. `/admin/review` opens for a wallet in `ADMIN_WALLETS` and refuses another.
10. Rollback if a step fails: programs cannot be downgraded in place; keep the previous `.so` files (dump with `solana program dump <id> prev-<name>.so` BEFORE the first upgrade) and redeploy them. The data written by new instructions (Protections, Invite gate) is additive and ignored by the old code.

### Checks on the reconciled branch (2026-10-16, ticket 40)

`pnpm build:programs` clean; the IDLs in `app/src/lib/chain/idl/` are copies of `target/idl`. `cargo test --workspace` 356 passed, 0 failed; `cargo clippy --workspace --tests -- -W clippy::all`: only the known macro warnings in the program crates (`cfg solana`, deprecated `realloc`). `forge test` 98 passed, 7 fork tests skipped (no RPC). App: `tsc`, `eslint src`, `vitest` 888 passed, `pnpm build:app`. Keeper: `tsc`, 115 tests. The bridge tests are part of `cargo test --workspace`.

## Yield Fee and Instant Redeem (2026-10-12)

ADR 0007. Deployer / upgrade authority `7zr1j185zT8r6jcysC4LyrdSEJ13Up3xq4TFu6KQqh7M` via `https://rpc.magicblock.app/devnet`; EVM deployer `0x96137cB99Fe2878299b672Ac967e88279f479d1C`. The previous SimLST vaults (Hoodi `0x8B099AbfC204E1a07D6CA686D302CE6cbC07a3A3`, HyperEVM `0xf70dafE2788881F6ae54Bea7342dcb3D9b92A316`) are abandoned with their Positions: they speak the 61-byte `YieldAccrued`, which the new bridge refuses, and their SimLSTs now mint only for the new vaults.

The HyperEVM vault no longer fits a small block (deploy gas about 3.37M, limit 3M): the deployer was switched to big blocks for the deploy (`evmUserModify usingBigBlocks`, Hyperliquid Python SDK) and back right after.

| Item | Hoodi (560048) | HyperEVM (998) |
|---|---|---|
| New simETH / simHYPE vault | `0x191700BA53C9437F3a31E082bcfd8bB85C865d26`, deploy `0x921295122a4dd56a874b1a1418fb4ec3bbfb41421f4aa20a66ddc7c82a69e359` | `0x61B46f64CDB75930a87955487aAb8A7711F757b5`, deploy `0xfba9e35df6a831512ca17e7392ee12dfb27974be789b6b22f790d9d477eab046` |
| `SimLST.setMinter(vault)` | `0x41dfb907190fe0858c35081cf8d0eadc194d2169cef9d266ca4e396d1bb386e9` | `0x413987063e62dd4be10f9bc2b25b5f379b02b56d8cfdd8b86f6e44e0ee7bad9c` |
| `setPeer(40168, Store)` | `0x437ef4e42572a1ba45d4dbc7de4dd82c1a705a8eba68483846f19bbb67d3cf3c` | `0x7f460c8a1c549b9b4ac99a9218b41b4cb9d4bdeeed8e5f2db40e08573a070b32` |
| Solana `set_peer_config` (also creates the `VaultTreasury`) | `dJkyavEX…AErKria` (VaultTreasury `4HdiKXa9ATujkaKeVuMLdXYtPaSNbqf6g2x5SikXxRs2`) | `56rLGBi8…kHHQ2RAW5` (VaultTreasury `3ZF8wmVAtudd8psmVPcGRJk7L4HXesrho3U35rNFi7j5`) |
| Solana `endpoint_init_oapp_pathway` | `22cK2a58…TJ7pBPejm2` | `4Mkbzojb…hLkfx8d8N3p` |
| `fundTreasury` | 2 simETH `0x7bf714ae434612153de8ba2ecbb3f321f61e27fe32017a289b72d002bd798705` | 7 simHYPE `0xb8e1d189fa3e8fd692dcf6cc7e0727036dda8b49b90abf0859e37d21206126fb` |

| Item (Solana) | Tx |
|---|---|
| `tesoro_core` extend +140,000 bytes, upgrade (1,292,656-byte .so; program data 1,298,360) | `g1cJa2qd…VR16sUgxoFKx` (slot 510206563) |
| `init_treasury(2000, 3500)` (at launch; the Instant Redeem Fee is now 2500 bps, 75% paid, set with `init_treasury(2000, 2500)`) (Treasury `BuWgG4Q7DYND13twkfu5gHVGpoK78GbWJzAeEgv6aDQr`, vault `7XLRyApCUdeTRyh7c7mLHh2zKE6X1ej1SFJ7F6hgrsU4`, Treasury Account `71hCesb8eED3yoFjgxDG8fSfqgZV4Ngfnr2sX3jHL5Yg`) | `5sNUnoUs…pTkDRvoqCyzno7` |
| `fund_treasury` 10 simSOL | `5s3pjNU3…AC73DTYjLkx8` |
| `tesoro_bridge` extend +115,000 bytes, upgrade (797,920-byte .so; program data 801,648) | `31dA5GFe…GixU4FGWVekv6m` (slot 510206833) |

Smoke tests (2026-10-12, after the app deploy `tesoro-j8cgfb7g7` from main `8592b20` and the keeper restart):

| Check | Result |
|---|---|
| SOL Advance at 80% | fresh wallet `8r8ZQX7H…Ty4RRv`, Position `7KJau2ahc1RwVgLJSHtVEyi7azjKbFA1dr1HXKonM2Nc` (5 simSOL, Principal 19.749 SOL, 1 month, $112.28): 1,034 Gemas (100% would be 1,293); open + advance `5QS2KjXb…4s9mndk`; the keeper's crank repaid the Debt about 10 min after open (`3E3Pn6PA…CYJ4zmgG`) |
| SOL Yield Fee 20% | over the first cranks the Position's vault gained 3,461,109 shares and the treasury vault 865,275: 20.0% |
| SOL Instant Redeem | QA wallet `qeE` (`3DCcK3Yy…ToK9k3J`) sold 1,000 won Gemas of Source `2PmMbYg9…HR4GcT3`: `4QnzaQ1N…u1ayWwft`, paid 13,507,452 simSOL base units (65% at the then 3500 bps fee; now 75%) from the treasury vault in the same tx; the Treasury Account took the 1,000 Gemas |
| SOL treasury refill | the keeper's next pass ran `redeem_treasury` 1,000 Gemas (`2aTzP8Zp…49Wo4Zsy`): treasury vault +20,780,696 (the full value) |
| HYPE Position | vault Position 1 (1 simHYPE): `openPosition` `0x50a0d3f750971cd44f2b7dc0423209ffc95864d7254362fc85f70b56d942ea9d`, `apply_locked` by the keeper, Advance 1 month at $25: 8 Gemas (100%: 10) `4DY94wVJ…KimQrMFkKX` |
| HYPE YieldAccrued (77 bytes) and mirror | `reportYield` `0xab2271532185fb61f7b4717b8b392211a6f6956129a5dfeb1114a9e557f94f49` (vault treasury +1.444e14 = 20% of gross); keeper `apply_yield` `5sjZQKWj…24AVyzBJd`: Debt 8 to 7, `VaultTreasury.reported_in` = 7,000,144,444,444,444,444 = the vault's `treasuryIn` |
| ETH Position | vault Position 1 (1 simETH): `openPosition` `0xc0d06d604aaafa476c072e8c5433f34a59639f1112a6d86ee8b357770b998e8c`, Advance 1 month at $3,000: 999 Gemas (100%: 1,249) `5c8edw6U…fBLXsnDCn` |
| ETH YieldAccrued and mirror | `reportYield` `0x3b4ee2af3f195e2cefc070f10fea03de3716732ad4688e1c95585b47cc3d93ac` then the keeper's: at 768 s the vault minted 5.333e15 wei gross, 4.267e15 to the Position, 1.067e15 to its treasury; `apply_yield` `5NGg8Gah…h21qzA`; Debt 999 to 0; `reported_in` = 2,001,066,666,666,666,666 = `treasuryIn` |

Not exercised live: Instant Redeem of ETH/HYPE-Sourced Gemas (`instant_redeem_to_evm` + `send_pay_instant`) and an EVM treasury refill. No won Gemas of a new-vault Source exist yet (they need a Match); both paths are covered by the bridge LiteSVM tests and the vault forge tests. The keeper's first Hoodi `reportYield` ran out of gas at an exact estimate (`0xcd1641050b384c82a75052fdddfdd6a0ecd1f048634331d3e312083adce8ddf7`): fixed with 30% headroom (`f82ed5e`, `c3be669`).

## Per-Position yield: EVM redeploy (2026-10-03)

Model: `docs/yield-model.md`, ADR 0005. `SimLST` now has a constant rate and a `minter`; `PositionVaultOApp` takes a fifth constructor argument `yieldMinter` (the SimLST) and mints `principalUnderlying * apyBps * simElapsed / (BPS * YEAR)` into itself on `reportYield` / `accrue` / Unlock / PayYield. Deployer `0x96137cB99Fe2878299b672Ac967e88279f479d1C`, Store PDA peer `0x60ae58df…c792`, 500 bps on Solana, same deploy commands as before (`script/deploy-oapp.sh`, now passing `yieldMinter`).

| Item | Hoodi (560048) | HyperEVM (998) |
|---|---|---|
| SimLST (**Simulated**) | `0xD82840623A7a00C37b0883d221Fa84e39ddA2a28`, deploy `0xde18ca5904b25407bdcad080c1ba6a240ec978e2a5081388a4ece3a33d577c31` | `0xC8A9AccD25ABDCF3FCBDE7123Cef8239B5bE7eF3`, deploy `0x215a433889e322be574802b4fc08979bfcec827ac42a9c01894055bac83cb46e` |
| Reserve funding | 0.1 ETH `0xe7f8bf5cdd9df3505eb88a8c71371dcf7e666ebea67b3aaef1288e30462c1a20` | 0.3 HYPE `0x0bfcce65a2b9a6a151884a9ac1ff6dfc0259f37b18f396cda129d6d26c54726e` |
| `PositionVaultOApp` | `0x8B099AbfC204E1a07D6CA686D302CE6cbC07a3A3`, deploy `0x4e31e2538621101284950f85795d13e4b32c60eafb71985d66b0010ece45c972` | `0xf70dafE2788881F6ae54Bea7342dcb3D9b92A316`, deploy `0xdde9888b9c73e42273978652e06a0e44efc36d3a836d6ba28d1080782049eddf` |
| `SimLST.setMinter(vault)` | `0xb8ebb284586719159683da4afc22b0096e110c7a2c61815095039188949cadf3` | `0x5b6854e7ba8ea02e5007d9e5a751d78cc8fa75c1175b7a08045f9b234fe58325` |
| `setPeer(40168, Store)` | `0xd7b78a78427d9e4e61021ceb6e9206745c4aad3f8fca8219bba4477e6236d825` | `0xe243ebefe1f8d821e10b05d26292e4e04cd46b573956c996f1b21d9d3082dba1` |
| Solana `set_peer_config` | `1dTDC8wo…V9CQ` | `3navPnLt…VT5yNb` |
| Solana `endpoint_init_oapp_pathway` | `2H4CwGbR…UD2gV` | `27kVbj7x…6RGiqYi` |

The wstETH vault on Hoodi (`0x61B46f64CDB75930a87955487aAb8A7711F757b5`) is not redeployed: it uses real wstETH yield (`yieldMinter = address(0)` behaves exactly like the old contract). **Abandoned** (not migrated, they keep the old rate model): the previous Hoodi simETH vault `0xF3F2361432e5066588B96c9A9acF0b7b2907AE0a` (SimLST `0x23B17A4c55867406E7CD5602c664E1447400c4a3`) and the previous HyperEVM simHYPE vault `0x23B17A4c55867406E7CD5602c664E1447400c4a3` (SimLST `0x4FF730663d88457990eAF47b23E19737E39BB238`), with every test Position opened on them. Their Solana `PeerConfig`s stay registered but unused; the keeper reports only Positions that exist on Solana, so those Positions keep getting reports until Debt 0 or are ignored if the vault is no longer readable.

Smoke test (2026-10-03, Position id 1 on each new vault, owner = deployer EVM address, linked to the bridge demo Account; 1 simETH / 1 simHYPE, 1-month Advance): Hoodi `init_position` `284QUqky…bZXHfz`, `openPosition` `0xb26e75db776d82719f2c3935a9a1160cb631840b5fd05cd5048bedcad9ddbc7a` (04:57:14 UTC), `take_advance` `4vR37YC6…zTKxzD` (1,249 Gemas at $3,000/ETH), `reportYield` `0x9f684805db8cd7990117c31c0114cc4ad23cb6e0dbf14011a19c9f795a87a116` (05:12:49, accrued 6.4932e15 wei = 1 ETH x 5% x 4,320 x 932 s / year), `apply_yield` `5LemYigo…zqXgvfy3XRA`: Debt 1,249 to 0. HyperEVM: `init_position` `5CwEtVH9…A7gN7y`, `openPosition` `0x86c6414820bbc6b368cad7e9cc2fe05a5d4bc127e0404e62336ccd37ce13aae0` (04:57:37), `take_advance` `4XKNjquW…rGh13` (10 Gemas at $0.025/HYPE), `reportYield` `0xce978d901e8e095d58ce5d0cc5d5f2d477ac03dae5ff82699ee5b2af5a3fd1cc`, Debt 0. The Advance is repaid when yield since OPEN reaches `principal x 5% / 12` (4.1667e15 wei), about 10.1 min after open at the then speedup of 4,320 (30-day month against 1/12 year); both messages DELIVERED. Both SimLSTs were then set to speedup 4,380 (`setRateParams(500, 4380)`: Hoodi `0xd8bfcbf86fae61c0e821c79aabeec9079366e10654b0ebb84df18ccf7df50f64`, HyperEVM `0x8adb35f2ae8d55f745caca260b0fbe99dd19bf9b1ac69e60c2e80e8e6587da6c`) so a month is exactly 10 minutes. Redeem/Unlock were not re-run on the new vaults.

## Per-Position yield: Solana cutover (2026-10-03)

Model: `docs/yield-model.md`, ADR 0005. Deployer `7zr1j185zT8r6jcysC4LyrdSEJ13Up3xq4TFu6KQqh7M` via `https://rpc.magicblock.app/devnet`. Scripts: `keeper/scripts/yield-smoke.ts`, `yield-crank.ts` (the one-off cutover and custody migration scripts ran once and were removed).

| Step | Signature |
|---|---|
| Borrowed 2.9 SOL (bridge-demo-owner) and 2.95 SOL (relayer) to the deployer for buffer rent | `4D6ioZJz...L34crH`, `2TnbUCtw...QezVm8` |
| `yield-cutover pre`: old `set_params` rebases `base_rate` at the then-current rate and sets speedup 4,380 | `3N161p7U...DzPgCF` |
| `sim_lst` extend +25,000 bytes, upgrade (401,160 bytes) | `43FhC7xy...mggq3F` |
| `tesoro_core` extend +20,000 bytes, upgrade (1,015,664 bytes) | `4SBAtHDT...6BhVMC` |
| `set_yield_authority` (tesoro_core `["yield"]` PDA `C9zdFERGijamSQVQ1D4hE3iabc99g1XcurKCnS6CuSAf`, config `EwAQxNE81ifE8r5vu9p1X5eGmPoNBucj2n9ooETL8BtY`) | `agMKcMqC...meoN2L` |
| `fund_reserve` 2 SOL | `2faitCFh...XW8BLe` |
| `migrate_native_custody` x45 (all custodies, 194/202 to 210 bytes, `last_accrual_ts` = migration time) | a second run found none left |
| Repaid borrowed SOL: relayer first (2.95), then bridge-demo-owner (2.9) | `2uN6Pppc...Ei1Ym3`, `2FxEzc1e...TYhSze` |

Smoke test: a fresh wallet (`6QrYEa7NhAqz2DcTpiHrxvzq6Gz5VYWUcPxEUjTr3ARG`) opened Position `Eu2m8cLkAgzyijDz1Hjasm6eAJjGHQMmfVpkgdPKqVAy` (5 simSOL, 1-month Advance, open tx `MnqT2BNP...cni49s`). Cranking every ~21 s took Debt 1,377 to 0 in about 10 minutes (about 50 per crank, linear); last crank `3MoVzhk8...9YRurm` (open Advance cleared). The Wallet quote reads 1 month about 10 min, 3 months about 30 min, 12 months about 120 min.

## Trading Duel (2026-10-03)

Deployer / upgrade authority `7zr1j185zT8r6jcysC4LyrdSEJ13Up3xq4TFu6KQqh7M` (`~/.config/solana/dev-2026-10.json`) via `https://rpc.magicblock.app/devnet`. Design and rules: `docs/games/trading-duel.md`.

| Step | Value |
|---|---|
| Program `trading_duel` (575,752 bytes) | `CNETsX9Gc78iApRNiGyAtiERKiHeD1yhHS8MwrfBAYyj` |
| Deploy | `616jDmGR...V3Xmgp` |
| Upgrade: `close_unstarted` added, crate built with `opt-level = "s"` (525,392 bytes, fits the allocated 575,752) | `ffTeUmYv...M2ti` |
| Upgrade: end price pinned (`END_GRACE_SECS` 4, last-mid fallback in `Duel.final_price`), `MAX_STALE_SECS` 2, checked arithmetic in the engine (526,152 bytes, layout unchanged) | `4gXAxxgD...mt8De` |
| `register_game` (authority PDA `["authority"]`, Studio Fee 300 bps) | authority `mPXSGjpEeSeJnmrBw3CKCoLbbftAsjsbiP1eE3wHcoe`, tx `2qEAdKkQ...JxjST2` |
| TEE validator whitelist (ProgramConfig `43amrCapYPLYz9tGPcdxw84A3Hby9j4kSTmDTCmu7xZb`) | `58oD5t2o...XveMXU` |
| Oracle feeds (MagicBlock real-time pricing, owner `PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd`) | SOL `ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu`, ETH `5vaYr1hpv8yrSpu8w3K95x22byYxUJCCNCSYJtqVWPvG`, HYPE `CxEkVoCUwSAprvAhdWRPH63JeioQVNDtyZYEMRXuLu6x`: read live on the devnet rollup and the TEE |

## Entry cap 8 (2026-09-30)

Deployer `AXwYStYVryJuZjNJjHHLPp6eVRc2TuESnW1pCMiUYrwV` via `https://rpc.magicblock.app/devnet`. `MAX_ENTRY_SOURCES` 2 to 8 in tesoro_core only (no CPI account change, so block_puzzle and holdem are not redeployed; program data already large enough, no extend). Layouts unchanged.

| Step | Signature |
|---|---|
| tesoro_core upgrade (buffer `3Nuy5y6u...`, own failed buffer `8aNweMCG...` closed) | `4LCYAMBa...o3JJh7` |
| Proof (`FRAGMENT=8 ENTRY=500 pnpm match` in `programs/block_puzzle/scripts`; two Accounts each with 8 Sources of 63 Gemas, entry 500 draws on all 8 Holdings per side, client `planEntry`): Match `1790759763687`, `open_match + open_session` (78,679 CU) | `3L2awzaM...1LJLpa` |
| `join_match + join_session` (74,747 CU) | `4NFr82Rd...aRXTCE` |
| `seal + commit_boards` (TEE), commit on base layer | `2XVcsjq3...VKh2nQ`, `t4QD2wLB...8kJJPq` |
| `settle` via CPI, 18 payout lines, 135,734 CU, 1,091 bytes (504 to 954 Gemas for the winner, 504 to 4 for the loser: entry 500, fees 50) | `3gH52EYA...yHLiHn` |

## Security remediation redeploy (2026-09-30)

All from the deployer `AXwYStYVryJuZjNJjHHLPp6eVRc2TuESnW1pCMiUYrwV` via `https://rpc.magicblock.app/devnet`. Findings: README → Security.

| Step | Signature / tx |
|---|---|
| tesoro_core upgrade (F-05, F-07, F-12; extended by 40,000 bytes first) | `fduJkqPr...YjCfy2` |
| `migrate_native_custody` x3 (existing native Positions `EyAHqa5j...`, `4bf37rTh...`, `2QxKeDKJ...`) | `4uX2R8BB...1iJua9`, `3A3ANsEG...oT3NTy`, `3hmyr3Er...gLgwmG` |
| block_puzzle upgrade (F-01, F-02, F-06, F-09; extended by 20,000 bytes first) | `32dytQEv...zNrLtw` |
| holdem upgrade (F-01, F-02, F-03) | `4qxWDa6w...KGrifB` |
| tesoro_bridge upgrade (F-07: `redeem_to_evm` signs `redeem_from_source`) | `2YKqDbwK...sPh3Rh` |
| F-01 whitelist: only the TEE validator `MTEWGuqx...` approved for block_puzzle (`keeper/scripts/whitelist-tee.ts`) | `4D4NCmU4...k6FmGQ` |
| F-01 whitelist for holdem (ProgramConfig `CVBjwJ8LaJS37zokHDjgkWASNPW9X5oWxmCHT2DvVKL3`) | `2vrazH11...inw1VC` |

The delegation program keeps a per-program `ProgramConfig` (`["p-conf", program]`); once it exists, only its `approved_validators` may receive that program's delegations. Both configs read back `[MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo]`. The Game programs also pin the validator themselves. Proof on devnet: `delegate_opener` naming a random validator fails with `InvalidValidator` (custom 6020) and leaves the Board owned by block_puzzle (checks in `programs/block_puzzle/scripts/evidence.json`); the DLP-level refusal cannot be reached separately because the Game refuses first.

### Smoke run (2026-09-30, after the redeploy)

| Step | Signature |
|---|---|
| Native Positions for both test wallets (10 simSOL, 3-month Advance, 3,415 Gemas each; `open+advance` p0 / p1) | `FyVcD8R9...48QJAo`, `5jqWFRRH...qdbvRD` |
| Block Puzzle Match `1790749508250` (`NATIVE=1 pnpm match`): open_match + open_session | `7pz29gLA...xdSgxA` |
| non-TEE `delegate_opener` refused (6020) | `2RbP7waL...HFW3vV` (failed tx) |
| join_match + join_session | `4zGn8q2X...dj124F` |
| commit on base layer | `2awAddd6...pX6FxF` |
| settle (scores 178 to 53, opener wins 900 net) | `2r5t8Jbm...mywv2g` |
| Hold'em Match `1790749624337` (3 hands, 500 entry; oracle-signed stand-in Positions): create_match | `3qzo33nz...6xV4LW` |
| Hold'em finalize (settled through tesoro_core by CPI, winner 950) | `5NUhPsUv...UVCsSx` |
| ETH: `init_position` (Solana, new vault id 1) | `qjM8xsWm...8hRhSQ` |
| ETH: `openPosition` 1 simETH on the new vault (Hoodi) | [`0x0b5ee0c63e3e8e0328660f7108218146dc611acf8b7cda96ae06e97ac22d2671`](https://testnet.layerzeroscan.com/tx/0x0b5ee0c63e3e8e0328660f7108218146dc611acf8b7cda96ae06e97ac22d2671): DELIVERED, `lz_receive` `2tMfASvB...kwfB6A` |
| ETH: `apply_locked` on Solana (Position `CUg7tLkma7UcjKmgvx7535RpGW4izxXbrtzXdmp93PMu` exists, principal 1.2659 ETH) | `4Xb58Szq...B7H9pU` |
| ETH: `take_advance`, `reportYield` (DELIVERED), `apply_yield` | `5qAnsrgw...uHE7WQ`, Hoodi `0xf5af84b679a8d6f561ae05b90b533442ab12af6b6d1b69c3626e527c61055dd4`, `2F3ByKXw...Xxq4eC` |
| ETH: `redeem_to_evm` 100 Gemas through the changed bridge instruction (F-07) | `tXeFQ19r...uzqSNm` |

## Ethereum Hoodi (chain 560048, Tesoro chain tag / LayerZero eid 40449)

Deployed 2026-09-30 by the deployer in `~/.config/tesoro/evm-deployer.env` via `contracts/script/Deploy.s.sol`.

| Contract | Address | Deploy tx |
|---|---|---|
| SimLST (simETH) | `0x23B17A4c55867406E7CD5602c664E1447400c4a3` | `0x46c8c1f13414846312321303a52600ff153d2e6847d11e17384682200e1957dc` |
| MockEndpoint | `0xf6a7F770bCA297414d11BDF7F5e580a54DAa3F89` | `0xf085ffa3e0001372053457d18f4f17d39c1050019b353886e0ddfd9bc3baa28e` |
| PositionVault (SimLST) | `0x5b0bF0a1dFf3DbE665Ef45175Dd72AcF1a541db9` | `0xebfeaae8203201e527d70b39049d3d68616f0db4e282077742e9258f82d12e21` |
| SimLST reserve funding (0.05 ETH) | to SimLST | `0xc0cafd62c302ad2301ee6d7a08933d2816fde83187ecbb1157a3c1c0ef97c124` |
| WstETHRateAdapter | `0x9C5fc1098a33Ec14a9c5a73c2cBa1CbcDD65AB37` | `0xb3c25015f35fea38336ed26a75e5752da3fda2db43f82802b9787ec4581ce22f` |
| PositionVault (real wstETH) | `0xf3cfE452C3E4cc9A6cbC0A66D41671D2A2C9c647` | `0x6ee1a120b18b3090216289125c180b9c0554c5c972bee05dc424f63653795232` |

External (Lido on Hoodi): stETH `0x3508A952176b3c15387C97BE809eaffB1982176a`, wstETH `0x7E99eE3C66636DE415D2d7C880938F2f40f94De4`.

Verified on chain: `WstETHRateAdapter.underlyingPerShare()` returns wstETH `stEthPerToken()` = 1.032056972493021269e18.

## HyperEVM testnet (chain 998, eid 40362)

Deployed 2026-10-02 from the EVM deployer `0x96137cB99Fe2878299b672Ac967e88279f479d1C` (the same key as Hoodi) through `https://rpc.hyperliquid-testnet.xyz/evm`, at 0.1 gwei. Small blocks were enough: no big-block switch was needed (SimLST and the vault each deploy well under the 3,000,000 gas small-block limit). Explorer: `https://testnet.purrsec.com`. Wired on Solana with 500 bps like the Hoodi SimLST vault. **Simulated yield** (simHYPE, 1 month = 10 min, unbacked faucet), the same `SimLST` contract as Hoodi with a configurable name and symbol (`"Simulated Staked HYPE"`, `simHYPE`).

| Item | Value |
|---|---|
| SimLST (simHYPE, **Simulated**, 5% APY) | `0x4FF730663d88457990eAF47b23E19737E39BB238`, deploy `0x31fab59a369662592dd30722fbdc85337f1f2958dcc8f4d9c3d9180375483f1f` |
| SimLST reserve funding (0.1 HYPE sent to the contract, backs accrued yield) | `0x9a21481390e9fa6cb7cde245528e74eaf2a52d4e725ec72babb6235cde644c32` |
| `PositionVaultOApp` (SimLST, simHYPE, **SIMULATED**) | `0x23B17A4c55867406E7CD5602c664E1447400c4a3`, deploy `0x3cf932210cf1bb06cac6469061c6356159c778f716a3c15ffcae68ba05944620`, endpoint `0xf9e1815f151024bde4b7c10bac10e8ba9f6b53e1`, delegate and owner = the deployer |
| `setPeer(40168, 0x60ae58df…c792)` (Store PDA) | `0x04e7ce9768e7e1a9363e49f0a7aa83c1f9e3ddc7e6281374eb38ae437d82574c` |
| Solana `set_peer_config` (eid 40362, decimals 18, 500 bps) | `2Q9TDYySiJ…TMpJQfp4` |
| Solana `endpoint_init_oapp_pathway` (eid 40362) | `3rPDZnMRVZ…DU2MaAqY` |

The SimLST address equals the one the spike OApp would have used (deployer nonce 0 on HyperEVM); the vault equals the address of the Hoodi SimLST (nonce 1). The Solana peer registered by the spike for that old address is inert.

Solana signatures below are abbreviated (first 10 and last 8 characters; the repo's pre-commit scanner treats a full 88-character signature as a possible secret key). The full values are in the branch report.

Smoke test, 2026-10-02, Position id 1 (owner = the deployer's EVM address, linked to the bridge demo Account `5LL7EmptMRWSroaQuK8CxzQpSeBwC1EQEnmc4cRhho8k`): every LayerZero message was DELIVERED, in both directions. The open S2 risk (a live executor and DVN on 40362) is closed.

| Step | Tx | LayerZero Scan |
|---|---|---|
| `init_position` (Solana, id 1) | `oA4LENWWEx…H9EPtiyZ` | |
| simHYPE `faucet` (10), `approve` (HyperEVM) | `0xf9cdb25f052fe58c6702ec270d7f4ff897388bda52caf124b4fcad1a6a641fb2`, `0x7fa086c6bb83947253c8ae611f172df2a27ec12c854e9fffa9048f209f5a2000` | |
| `openPosition` 1 simHYPE, 1 month (HyperEVM to Solana) | `0x3ef381ea4e1b16dec2ea719db2b7d0dbaf900eec568ff5b0192f96fdea36a797` | [scan](https://testnet.layerzeroscan.com/tx/0x3ef381ea4e1b16dec2ea719db2b7d0dbaf900eec568ff5b0192f96fdea36a797): DELIVERED, GUID `0x886fac03e42a1b4311b443e03a2a04f122750f90c39fe9e700fd682eb573fe91`, `lz_receive` `52j4BBioRz…xbDJrjkc` |
| `apply_locked` (principal 1.001178 HYPE, tesoro_core Position `BHVeYiAZxNzsFj5PrSSTHaCmFZehyKJtwofqEwZFtNZY`, chain byte 2) | `3W7MLK4ZuF…SiWUgFQk` | |
| `take_advance` (oracle price $25, 1 month): 10 Gemas | `4Utxa6gh8x…3PsjFJqt` | |
| `reportYield` (HyperEVM, 0.00239 HYPE accrued) | `0x9034cb00fa265504bbb7dd5628b659c231e935696b7f4a4d8a0b26410f0fa324` | [scan](https://testnet.layerzeroscan.com/tx/0x9034cb00fa265504bbb7dd5628b659c231e935696b7f4a4d8a0b26410f0fa324): DELIVERED, GUID `0xa112cd50811d3575a48ed8b72fe7c190c0ccd6e409887caa9b2877162a31bc89`, `lz_receive` `GjwsF5K4qj…7321nGfZ` |
| `apply_yield`: Debt 10 to 4 Gemas | `3Dh7F6QhZY…Bge7Q5MQ` | |
| `redeem_to_evm` 6 Gemas | `4FsXmoeWRf…4MHSNBhs` | |
| `send_pay_yield` (Solana to HyperEVM) | `wQnnoSEzND…EiqRii82` (fee 312,102 lamports) | [scan](https://testnet.layerzeroscan.com/tx/wQnnoSEzND…EiqRii82): DELIVERED, GUID `0xd6f9c67be43c9eec0dd1062db4b2d8fa04979620c8c3f6eff2811ee65b0ce7b3`, HyperEVM tx `0xad3c7dfbc25a18dbb833d93e1d99bc55cd822d13d4d3496618339b5fe4ddf3a5` (status 1) |

Driven from the web app (2026-10-02, dev wallet `?dev=hype1` on `next dev`, 390 px, Wallet HYPE tab; EVM `0x6446CB65Af52036EE31e65f14A49104b74d22160` funded with 0.05 HYPE by the deployer, `0xb8ddf6c8d47a8eb2b1fb57d9a4532a1fbb40f19226f199372782ef1dbefc30d4`): simHYPE faucet, link, approve, `init_position`, `openPosition` (Position id 2, 1.0118 HYPE, Advance 37 Gemas at Coinbase HYPE-USD), `apply_locked` and the Advance by the app, Report yield (`reportYield` `0x250532e5a1cde1f1d98c2f3e55be386ee842cfaaef5a6c23eff805670b79d947`, then `apply_yield`), Redeem 8 Gemas (`redeem_to_evm` `9X9pCrsi7A…sddtwCnm`, `send_pay_yield` `3s8ZUbZo83…acEdgE37`, "simHYPE arrived on HyperEVM"; Scan DELIVERED, HyperEVM tx `0x6ab42dab0cd86ca1f6ff8f26952a1df31bcbfefd319370f509b80464976dad11`, vault `paidUnderlying` 9.006e14). Open tx `0x23c866a74bcce9ce193e41554228ca92673b9347f85510e77ba4e9deb3b088be`.

Latency (source block time to destination block time, from Scan): `openPosition` 38 s, `reportYield` 37 s, `send_pay_yield` 78 s. Fees: `quotePositionLocked` 0.0074039 HYPE and `quoteYieldAccrued` 0.0074011 HYPE (the caller pays quote + 20%, excess refunded); gas is negligible at 0.1 gwei. `send_unlock` is proven below.

### HyperEVM: top-up, Unlock and Backing (2026-10-02, dev wallets on `next dev`, Solana devnet + chain 998)

**HYPE top-up.** The server relayer EVM key `0x0aa6F8bB9c163730951f457b5B210bAe8b4997f8` was funded with 0.4 HYPE by the deployer (`0x6792089e896c1bcc03387e1efdb9fe456a6aa324b405f563b8db63ecd1fa7180`). `POST /api/eth-bridge` step `fund-hype` (0.03 HYPE to a wallet under 0.02, once a day per EVM address / Account / Privy user, `TESORO_HYPE_TOPUP_MAX_PER_HOUR` = 5 an hour in total, refuses when the relayer would drop under 0.05 HYPE) dripped to six fresh dev wallets from the Wallet HYPE tab "Get test HYPE" button; each arrived in 10 to 25 s. Guards are unit tested (`app/src/server/hype-topup.test.ts`).

**Unlock.** Dev wallet `hypeA` (Solana `2z2Z...BUFd`, EVM `0x0597E1c2D721Ac3499ffe143225Ff3482Dbca788`), vault Position 5: 1 simHYPE, 1 month, Principal 1.0415 HYPE, Advance 38 Gemas, opened 04:16 UTC.

| Step | Tx | LayerZero Scan |
|---|---|---|
| `reportYield` (keeper, seq 2) then manual `reportYield` (seq 3, deployer, accrued 0.0093 HYPE) | `0x70dcb59361fe10eff2e222fe15ccd5c410bd4ca0ec71f7d661697b0ed5a5e736` | [scan](https://testnet.layerzeroscan.com/tx/0x70dcb59361fe10eff2e222fe15ccd5c410bd4ca0ec71f7d661697b0ed5a5e736): DELIVERED, GUID `0x840e42c268c0198c80ff80de9cf1f005785e9a532e602754799d31d27caf9f40` |
| `apply_yield` seq 2 and seq 3 (keeper): Debt 38 to 0 | `2CF3wxJF...wEFNob4H`, `2MfgQ6v4...Byk3yjQi` | |
| `tesoro_core::unlock` (the app, Wallet "Unlock") | `2Mv7J7oq8h...bRRaZBaP` | |
| `send_unlock` (the app via the relay, 04:44:25 UTC) | `UUpeGz425j...NR6cUcvG` | [scan](https://testnet.layerzeroscan.com/tx/UUpeGz425j…NR6cUcvG): DELIVERED in 65 s, GUID `0xe12aaaae4f87008172fabd6cf648ff43335a726cb3222e83c2b4d75790930e84`, HyperEVM tx `0xbebc93139f75c6a5240d1ba922c184f7449149984de85ffbca0df59c000e11c9`; vault Position 5 `unlocked = true` |

**Backing with HYPE-Sourced Gemas.** Backer `hypeB3` (EVM `0x88b961c49D11e3b9A781FD6ABD948B53C80511C7`): 10 simHYPE, 3 months, 1,156 Gemas, all HYPE-Sourced. Player `hypeP` (a SOL-Sourced Account) posted a 500 Request; the Backer answered with a 40% Offer (500 reserved from the HYPE Gemas); the Player accepted and entered the Queue; opponent `hypeH` (its own HYPE Position, 1,190 Gemas) queued at 500. Block Puzzle Match `3581836887530`: Player 366, opponent 0 (the opponent's run idles), `settle` `5CbCE8SQqV...6gRopKmJ`. Result: entry 500 back to the Backer first, fee 50, surplus 450 split 180 Player / 270 Backer. The Player's Wallet then lists the winnings under "Pending by Source" as `HYPE · D3jj...Exb9's Position` (154 Gemas pending at 14% of that Position's yield accrued, the rest redeemable), the Backer's as the same Source (231 pending); both are paid in simHYPE on HyperEVM by `redeem_to_evm` + `send_pay_yield` as soon as the yield lands. With a SOL-Sourced opponent (Match `3581835206452`, settle `4RWNQiC3Ss...LzaMaLCJ`) the same +180 shows under the loser's SOL Source instead, so the Source follows whose Gemas were lost, not the Backer's. Two Matches in which the run was missed ended 0 to 0: the Match settled as a Draw and the entry returned to the Backer (nothing owed by the Player).

**Redeem (Backer's HYPE Gemas).** `hypeB3` redeemed 1,158 HYPE-Sourced Gemas through the Wallet Redeem sheet: `redeem_to_evm` `5eXyXXfvHR...`, `send_pay_yield` `23oN4gstiL...gxF4SJsy`, Scan DELIVERED, GUID `0xaac813187c453ca631a27d9384c79c1a150b0170058378b0c025f0d93773cf7e`, HyperEVM tx `0x135610de92135a993842008c07a61f44f0600b3999f53b49dbb49dc5d4172ea8`.

Keeper note: its `KEEPER_MAX_HYPE_PER_HOUR` of 0.03 was exhausted by two Positions an hour; the Unlock run reported seq 3 by hand from the deployer (Debt reached 0 after about 2.2 simulated months, 22 min).

## Solana devnet

Deployed 2026-09-30 from the deployer `AXwYStYVryJuZjNJjHHLPp6eVRc2TuESnW1pCMiUYrwV` (upgrade authority) via `https://rpc.magicblock.app/devnet`.

| Program | ID | Deploy tx |
|---|---|---|
| tesoro_core | `AR9c426k5531GhYNSvQAz3YhpBvCc5x22YaKCesTAckh` | `t2kA9H15...9w3WWm` |
| block_puzzle | `5WVV5k7ZrLP4LQ6mTpToLppF41cq2kasmW2bTnXVo7dj` | `5ok3zXTJ...jpRYUP` |
| holdem (S1) | `CjhY1WkwetHYx56uvqRGGA3XuyShXrALSZkB3GjVusbE` | see docs/spikes/S1.md |

tesoro_core setup (idempotent, `programs/block_puzzle/scripts/devnet-match.ts`):

| Step | Signature |
|---|---|
| `initialize_config` (admin = deployer, oracle = `~/.config/tesoro/oracle.json`, platform fee 200 bps) | `54xsxnDE...t5761B` |
| `register_game` (block_puzzle, authority = PDA `["authority"]` of block_puzzle, studio fee 300 bps, studio recipient = the deployer's Account) | `4TAsGBsX...7nP3FH` |

Block Puzzle end-to-end Match (two test wallets, devnet TEE, settled through tesoro_core by CPI): see `docs/games/block-puzzle.md`; settle tx `221GKqoz...mJGsRg`.

The oracle and test-wallet keys are in `~/.config/tesoro/` (`oracle.json`, `block-puzzle-testers.json`), not in the repo. The tesoro_core on devnet includes `extend_match_deadline`.

### sim_lst (SIMULATED liquid staking token — "Simulated yield · 1 month = 10 min")

| Item | Address |
|---|---|
| Program | `WgcM5GessXmBx91ggdMrgFEVaitNQBJZ3KTmz1VqD4F` |
| Pool PDA (`["pool"]`) | `Fc9UUnGEDapkBDM3mPayjqVDLYHokKCPwSLdbvKBUvPL` |
| simSOL mint PDA (`["mint"]`, 9 decimals, authority = pool) | `3Q2VRPmdAZHutWNhE2Rof9Pdg6MnTMotXucmoD5cgAZJ` |
| Vault / reserve PDA (`["vault"]`, system-owned SOL) | `2fQyEVMJNzGmaccxpbzhqMRFSpx9mf1kjsZRAMMRNKDm` |
| Admin / deployer | `AXwYStYVryJuZjNJjHHLPp6eVRc2TuESnW1pCMiUYrwV` |

Config: APY 7% (700 bps), speedup 4,380 (1 month = 1/12 year of yield per 10 minutes; was 4,320 until the per-Position yield model), faucet 10 simSOL per user per hour.

Rate (SOL per simSOL, 1e9 fixed point): `base_rate + base_rate * apy_bps * ((now - base_ts) * speedup) / (10_000 * 31_536_000)`.
Linear between checkpoints; `set_params` rebases first, so changes compound. Read it from the `Pool` account
(`base_rate`, `base_ts`, `apy_bps`, `speedup`) or via the `get_rate` instruction return data. Yield is paid from the
admin-funded reserve; withdrawals beyond the vault balance are refused. The faucet mints unbacked simSOL.

Helpers: `scripts/sim-lst` (`pnpm rate`, `pnpm faucet`, `pnpm tsx src/cli.ts init | fund <sol>`).

Deploy status (2026-09-30, via `https://rpc.magicblock.app/devnet`):

| Step | Signature |
|---|---|
| deploy | `4Ttfse8f...gQmgJ3` |
| init (7% APY, 4,320× speedup, faucet 10 simSOL/h) | `3nVnaaBR...LqwRaV` |
| fund reserve 20 SOL | `4bvoXZ8z...CCvH2r` |

### tesoro_core upgrade: Solana-native Positions (2026-09-30)

Backward-compatible upgrade of `AR9c426k5531GhYNSvQAz3YhpBvCc5x22YaKCesTAckh` via `https://rpc.magicblock.app/devnet` (adds `open_native_position`, `take_native_advance`, `accrue_native_yield`, `sweep_native_surplus`, `set_price`; `redeem`/`unlock` pay from the vault for native Positions). See `docs/tesoro-core.md`. SIMULATED yield.

| Step | Signature |
|---|---|
| upgrade | `5PSa6jL4...Lwf2VZ` |
| `set_price` ($150, oracle) | `49aXJZc4...bpPDCy` |
| sim_lst `faucet` (10 simSOL) | `63RaEhuZ...8yzori` |
| `open_native_position` 5 simSOL + `take_native_advance` 1 month (447 Gemas), one tx | `5FnLCAT7...Xo9xrL` |
| `accrue_native_yield` at ~4 min (Debt 447 -> 264) | `5mfF6GnN...12Q2uy` |
| `accrue_native_yield` at ~10 min (Debt to 19) | `5oqgvsFQ...U7RyPj` |
| `redeem` 428 Gemas (simSOL paid from the vault) | `YYXanf8B...nT23yd` |
| `accrue_native_yield` (Debt 0) | `4biN5G5P...SZ7XpS` |
| `redeem` last 19 Gemas | `2gw9L616...HSsPRg` |
| `unlock` (Principal simSOL returned; wallet 9.999999999 simSOL) | `HZWYkvfh...djzsGK` |

Position `2QxKeDKJfWvGa6uNwXG6533ZpNTazyoUEXj4ALRj2Zb6` (owner wallet = the deployer, nonce 1). One month of Horizon takes about 10.1 min because sim_lst accrues per 30-day month while the Advance projects 1/12 of a year. Helper: `scripts/native-position` (`RPC_URL=https://rpc.magicblock.app/devnet pnpm cli status`).

## Cross-chain bridge (LayerZero V2), 2026-09-30

Details, flow and every proof tx with LayerZero Scan links: `docs/cross-chain.md`.

| Item | Value |
|---|---|
| `tesoro_bridge` program (Solana devnet) | `5bzDVZKazyknCCcLRAyNz3TNxDfiPdPcQEavvBfdwvTQ`, deploy tx `4nQnHMsK...W32sEZ`, upgrade authority = deployer, keypair `~/.config/tesoro/deploy-keys/tesoro_bridge-keypair.json` |
| OApp address (Store PDA, EVM peer) | `7WQLHW8EuyV1V8tWNh8DQGu7mVRgaHGgLU7fi8G91rVw` = `0x60ae58df1215bf45cc054e633b49c92a3b1309f76075bac72b26e0c6e1c0c792`; `init_store` `3bHFM3Rh...aiK2kb` |
| Bridge authority PDA (`["authority"]`, tesoro_core source authority for Ethereum and HyperEVM) | `FEgxs5f7zavRaR7tZJBNZzrYeCMGegMpMWFiHjvyvaLg`, `set_source_authority` `3JUc3Vd7...7qkNkb` |
| tesoro_core upgrade (adds source authorities; includes the native-Position instructions already on devnet) | `bpyct2A3...pkgFsG` (extended by 60,000 bytes first; built from `integ/core-source-native-30-09-2026` = native branch + the source-authority commits) |
| **RETIRED (F-04, replaced 2026-09-30, see below)** Hoodi `PositionVaultOApp` (SimLST, simETH, SIMULATED) | `0x8289fa2e5A7a57618A93B93fc720B85eF3E87b7c`, deploy `0x1abcc8cdbe7c185655ee163bde3316ddbc5bc839c607f6881c6b3cfb69e9c0f9`, `setPeer` `0xff68a61d706539d72ee6faeabc2ae9568d9b9530d55c3f18a894500b2427a1e6` |
| **RETIRED (F-04)** Hoodi `PositionVaultOApp` (real Lido wstETH) | `0x214A695C1F9F0136D87c459fa542878da1128DeD`, `setPeer` `0x0f9531f634fab3c48c66b3f7c9706aaecb6fe85a7a53dd74d4227876080e53f6`; wired on Solana with 300 bps, not exercised end to end |
| Solana `set_peer_config` + pathway init | SimLST vault: `5aGWx8kE...FH4mV8`; wstETH vault: `3avujqcn...EREbrz` |
| HyperEVM | deployed 2026-10-02: see the HyperEVM testnet section above |

The vaults deployed earlier with `MockEndpoint` (table above) are superseded by these.

### F-04 replacement vaults (2026-09-30)

The fixed `PositionVault` (per-seq idempotency) is not upgradeable, so the two LayerZero vaults were redeployed with the same constructor arguments (`contracts/script/deploy-oapp.sh hoodi sim|wsteth`). The old vaults stay on chain but are retired: the app, keeper and scripts point at the new ones, and the old ones keep the old ordering bug, so nothing new should be opened there. Test Positions stranded on the old SimLST vault (owner deployer / dev wallets, ids 1 to 4 in `docs/cross-chain.md`, all unlocked or test-only) are not migrated; the Solana `PeerConfig`s for the old vaults are left registered but unused.

| Item | Value |
|---|---|
| Hoodi `PositionVaultOApp` (SimLST, simETH, SIMULATED) | `0x6c836b96464B5D1b55536d5a34D023528eaEe4bD`, deploy `0xa43b133c433e7a19093f3f5d708cf727d2aaa53dafe9ba67990bc70b3a6ec334`, `setPeer` `0x6e56407fe0823262b6aaa54b27ec566c057aecb269279e412903a702904e664a` |
| Hoodi `PositionVaultOApp` (real Lido wstETH, not exercised end to end) | `0x50f5f66994554ca582136b5C00B9Ce0951B314BF`, deploy `0x453dfe52bc0a945e4f10293da1f83f5d16bf6f3a736332d30fb38e3a066524d9`, `setPeer` `0x39becb431fdeb48859cbd146d58381aaa64a92b154df91dd737a2cf10f01bed1` |
| Solana `set_peer_config` + pathway init, SimLST vault (500 bps) | `dVMHkD46...RCMg1u`, `5LmAiyaJ...vwvfYX` |
| Solana `set_peer_config` + pathway init, wstETH vault (300 bps) | `2YgxL9cm...bc3BCW`, `213Yyc7B...hng2TT` |
| HyperEVM | deployed 2026-10-02 (the same commands with `hyperevm`): see the HyperEVM testnet section |

### SP-01 / PR-01 replacement vaults (2026-10-01)

The implementation review found that `PositionVault` kept accruing yield on shares it had already paid out, so a later PayYield silently paid less than the claim (SP-01), and that it accepted a Principal too large for `u64`, which could never open on Solana or unlock (PR-01). Fixed in `3197c8a`; the vaults are not upgradeable, so both were redeployed from it with the same constructor arguments (`contracts/script/deploy-oapp.sh hoodi sim|wsteth`, then `oapp.sh peer` and `pnpm lz wire 40449 <vault> 18 <bps>` in `bridge/`). The F-04 vaults above are retired: the app points at the new SimLST vault, and Positions on the old vaults are not migrated (they keep SP-01).

| Item | Value |
|---|---|
| Hoodi `PositionVaultOApp` (SimLST, simETH, SIMULATED) | `0xF3F2361432e5066588B96c9A9acF0b7b2907AE0a`, deploy `0x0d45cdf7fbe8ecc1cd82155e72d33aed6206544fb48947b80fbedf600a1b8cee`, `setPeer` `0x9d352078192aa312f274bb9732a5d8066377f3945021e11484c5b59f2417464f` |
| Hoodi `PositionVaultOApp` (real Lido wstETH, not exercised end to end) | `0x61B46f64CDB75930a87955487aAb8A7711F757b5`, deploy `0x502a8297eade0c53b12ae39ef78b3fd1ea40b69185fc598796f9331a4f3dff5f`, `setPeer` `0x70a76b37918f2fe42508fe5c8fc50623dfc5299b8bb6e6281502a8595d19596e` |
| Solana `set_peer_config` + pathway init, SimLST vault (500 bps) | `5sGQ9UzB...kL3YoY`, `2EjWCc2u...GRbkNE` |
| Solana `set_peer_config` + pathway init, wstETH vault (300 bps) | `vFB47JQR...eQCjtB`, `Ao364P96...X3PPwf` |
| Smoke: `init_position` id 1 (Solana) | `yYape2rm...1EFQkN` |
| Smoke: `openPosition` 0.01 simETH, 1 month (Hoodi) | `0x1c886400dd75ccb703abf18fc92a3f9abbf4180a3d42711d084d455bfc90df62`: delivered in about 80 s; `apply_locked` by the keeper (tesoro_core Position `En4vexXm5uWeyT3WroGnGR6rcToHb3Mee4ED4C4A7UbQ` Locked, principal 17,120,273,972,602,739 wei) |
| Smoke: `reportYield` id 1 (Hoodi) | `0x36b25666d10e4c8558836fa5d2a16f9628105bfc1a6f800dcbfb2c1af5dd3de3`: SUCCEEDED in about 90 s, `lz_receive` `2xeKYZwG...f5XaQ5`; applied (tesoro_core cumulative 8,219,178,082,191 wei, seq 2) |

### Web app native Position flow (2026-09-30, dev wallet `?dev=nat2`, browser at 390 px)

Driven from the Wallet screen (`app/src/app/wallet/NativePositions.tsx`) on `https://rpc.magicblock.app/devnet`. SIMULATED yield (1 month = ~10 min).

| Step | Signature |
|---|---|
| Get test simSOL (sim_lst `faucet`, 10 simSOL) | `3Gsq3WZU...pY7nyC` |
| Open Position 1 simSOL + Advance 1 month (91 Gemas), one tx | `5gjwktyy...DobpBz` |
| Refresh yield (`accrue_native_yield`) at ~6 min: Debt 91 -> 36 | `4eBamEVA...2q5Xt7` |
| Redeem 55 Gemas into simSOL | `t6jQBVFx...TpJQMj` |
| Unlock (crank + unlock in one tx, Debt zero) | `3A6xCokh...aLkMBn` |
| Sweep surplus | `31d4VuHd...LEVtQM` |

Keeper (`pnpm --filter @tesoro/keeper once`): `set_price` from Coinbase spot ($119.58, devnet price feed; Pyth Hermes now answers 401 and CoinGecko 403 from this host, so the chain falls through), `3PptTaJC...cWNSmF`; `accrue_native_yield` for both native Positions with Debt, `5k4rDPR6...MHzmTE` and `5yLS3dT9...1N7Ywh`.

## Key compromise response (2026-10-01)

The Solana key `AXwYStYVryJuZjNJjHHLPp6eVRc2TuESnW1pCMiUYrwV` (`~/.config/solana/id.json`; upgrade authority, `tesoro_core` / `tesoro_bridge` / `sim_lst` admin, LayerZero OApp delegate, owner of the fee-recipient Account) was compromised: its 24.63 SOL were swept at 05:26 UTC (`2WbwBf9X…FgYqiMWR`). Everything it controlled now belongs to `7zr1j185zT8r6jcysC4LyrdSEJ13Up3xq4TFu6KQqh7M` (`~/.config/solana/dev-2026-10.json`), the default key path in this repo's scripts and `Anchor.toml`.

| Step | Value |
|---|---|
| Upgrade authority of all 5 Tesoro programs (and the founder's other 43 devnet programs) | `7zr1...qh7M`; 4 deploy buffers closed to it (8.09 SOL recovered) |
| `set_admin`, gated on the upgrade authority, added by upgrade (tesoro_core +60,000 bytes extend, sim_lst +70,000) | tesoro_core `4yrLnfVc…iQGeidxk`, sim_lst `66NvN38u…dm5S6KtU`, tesoro_bridge `FmpLYriy…zxuBrKC2` |
| `set_admin` tesoro_core Config / sim_lst Pool / tesoro_bridge Store + LayerZero delegate | `2oxRxRfp…WQKzQixe`, `2uPwCUCH…cH2n56bQ`, `5Mgm7mhW…c2J6PWHu` |
| Platform and Studio Fee recipient moved from `CbyA8Pk3...NnDA` (owned by the compromised key) to `GXQse6RG4hqY57fhRJX3W7yzhkwmaqZUHxaJArJWrMGK` (oracle and fee rates unchanged) | `create_account` `4m37su2j...`, `update_config` `acUHJjy3...`, `register_game` `2sndMr7y...`, `3HaoAfku...` |

Gemas the old fee Account already held stay under the compromised key. The web routes use relayer keys (`~/.config/tesoro/relayer.json`, `relayer-evm.env`); the oracle, keeper and EVM deployer keys are unchanged.

