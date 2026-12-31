# Keeper

Off-chain service for what no Player transaction can carry (ADR 0016). Every step is idempotent, permissionless on chain (the keeper is just a fee payer) and logs one line per action. It runs against the paid-entry `tesoro_core` (every address starts with the `"v2"` seed; the app's `core/pdas.ts` and `core/state.ts` are the only readers of its layout).

## What runs

Each systemd timer starts a command that runs once and exits. The TypeScript CLIs accept `--dry-run`. Notify cron uses `curl`.

| Run | Started by | What it does |
|---|---|---|
| Tournament run | `deploy/tesoro-tournament-run.timer` (1 min) | opens every Tournament that is due, then takes each Tournament as far as the chain allows: seal, draw, prizes, rollover, closes (`src/tournament-run.ts`, below) |
| Safety sweep | `deploy/tesoro-safety-sweep.timer` (5 min) | refunds an Open Match nobody joined past its deadline, finalizes an Active Match whose committed Table holds a result, refunds a joined Match that got no table in 5 minutes, closes a Closed Match (`close_match`, rent back to its payer); hourly balance check |
| Janitor | `deploy/tesoro-janitor.timer` (daily 03:30 UTC) | receipts, pair records, Assignments, Listings |
| Hold'em reveal | `deploy/tesoro-holdem-reveal.timer` (1 min) | reads every Hold'em table of the current generation from the rollup in one call and does the steps anyone may send when no Player's page has (`src/holdem-reveal.ts`): the `reveal` a closed street is owed; `claim_timeout` for a turn clock 30 s over, unless the other Player missed their last turn too (both left: the Match refunds both at its deadline) (it reads the table again and names that read's deadline; `KEEPER_HOLDEM_CLAIM_TIMEOUTS=0` turns it off); `commit_table` for a finished table whose result is not committed, once the Sponsor can pay, and again for a result whose commit never reached base (the rules of `src/recommit.ts`). Every call has a 5 s limit and a run reports within 30 s; work not tried yet goes before work that was tried and failed, and two of the eight workers take the tried work first. A real run happens only inside the unit: run one by hand with `systemctl --user start tesoro-holdem-reveal.service`; the CLI refuses a real run started any other way, so systemd's one instance and 45 s limit are the only run control. `--dry-run` runs anywhere, prints the generation and where its TableConfig came from, and writes nothing. The rollup login is kept in `tee-session.json` in the state folder (mode 600) and reused until an hour before it expires. It needs the base layer for the TableConfig, every 10 minutes (it runs on with the remembered one when base is down), and to look at base's copy of a table whose result may not have arrived. |
| Table clock | `deploy/tesoro-table-clock.timer` (1 min) | ends what a Trading Duel or Block Burst Match left on its table when every page closed, 30 s after its window (`src/table-clock.ts`): `expire_start` and `end_match`; `close`; `commit_table` for a result never committed. Two of its eight workers per Game take steps an earlier run left open first, the one tried longest ago before the others. A real run happens only inside its unit, as for the Hold'em reveal. Vanguard is left out: its `claim_timeout` is left to the Players' pages |
| Table-pool repair | `deploy/tesoro-table-pool.timer` (15 min) | republishes each Table's live epoch to `table_pool`, Sponsor balance alerts |
| Notify cron | `deploy/tesoro-notify-cron.timer` (5 min) | calls the app's `/api/cron/notify` |
| Admin | by hand: `src/admin-cli.ts <tables\|refill>` | Tables, Sponsors, Fuel |

The Season run, the price writer, the Treasury, Instant Redeem orders, counters, Pools, stake-pool updates, the bridge and LayerZero jobs, fee batches, EVM jobs and the 20 s loop (`src/index.ts`, with its Dockerfile and Fly config) were removed with the paid-entry core; the core has no instruction for them.

```
pnpm --filter @tesoro/keeper typecheck
pnpm --filter @tesoro/keeper test
pnpm --filter @tesoro/keeper exec tsx src/tournament-run-cli.ts --dry-run
```

Common flags / env: `--max-sol-per-hour <n>` (`KEEPER_MAX_SOL_PER_HOUR`, 0.5), `--rpc <url>` (`KEEPER_RPC`, default `https://rpc.magicblock.app/devnet`), `KEEPER_KEYPAIR` (`~/.config/tesoro/keeper.json`, created on first run, never in the repo), `KEEPER_STATE_DIR` (`~/.cache/tesoro-keeper`: the history cursor lives there), `KEEPER_LOOKUP_TABLES`. The keeper refuses to start unless `KEEPER_RPC` and `KEEPER_GPA_RPC` are Solana devnet. The compromised key `AXwY...` is refused as payer. The keeper never funds itself. The timer jobs that send on the base layer (Tournament run, safety sweep, janitor) share one hourly cap: every transaction is written to `<KEEPER_STATE_DIR>/spend-<day>.jsonl` before it goes out, and again with what it took from the payer, read from the transaction itself. Refunds, cash-outs, draws and settlement are owed to Players and are never stopped; above the cap they alert. Opening Tournaments, clean-ups and small prizes (up to 80% of the cap) wait for the next hours; small prizes stop waiting three hours before the cap could no longer pay them all in their claim window. Limits: two jobs that check at the same moment can go over by one transaction each; the first hour after a deployment, or with the files gone, starts from zero; damaged lines alert and are not counted; one state folder serves one wallet. `src/admin-cli.ts` is run by hand and not capped.

## RPC credits

Each TypeScript CLI reports job credits (`credits <job> <n>`), then calls across all jobs by RPC method (`credits method=<name> n=<count>`), then `credits run total=<n> calls=<n>`. Methods appear in descending call count, with ties sorted by name. Filter by systemd unit to see one timer's calls, for example `journalctl --user -u tesoro-table-pool -o cat | grep 'method='`.

The meter (`src/credits.ts`) counts 10 Helius credits for `getProgramAccounts` and 1 for every other call. On mainnet a plain `getProgramAccounts` throws. New scans use `scanProgramAccounts` (paged `getProgramAccountsV2`, with plain `getProgramAccounts` on RPCs without V2).

## Alerts

Alert emails go to both founders through the app (`POST <NOTIFY_URL>alert` with `NOTIFY_SECRET`). Off when either is unset. The Tournament run keeps each alert in `<KEEPER_STATE_DIR>/tournament-alerts.json` until the app took it and posts it again every run; a run that leaves one behind fails. A file it cannot read is set aside as `tournament-alerts.json.unreadable-<ms>` and fails that run; while the file cannot be written nothing is posted and every run fails. So that one process writes it, a real run starts only inside its unit (`systemctl --user start tesoro-tournament-run.service`).

| Alert | Sent by | When |
|---|---|---|
| A key is low on SOL | safety sweep, hourly balance check (`src/balance-check.ts`) | keeper payer, oracle (`ALERT_ORACLE_SOL_ADDRESS`) or relayer (`ALERT_RELAYER_SOL_ADDRESS`) under `ALERT_MIN_SOL_KEEPER|ORACLE|RELAYER`, plus `ALERT_EXTRA_SOL` accounts |
| A Game's Sponsor is low | Table-pool repair | under `ALERT_MIN_SPONSOR_LAMPORTS` |
| A Match is stuck | safety sweep | a Match the sweep sent to twice is still in the same place |
| The database missed a Match | safety sweep | a Match that needed the sweep was found only by the hourly chain scan |
| A janitor part failed | janitor | one of its parts threw |
| Small prizes refused | Tournament run | a program refused them; once a day per Tournament while they stay unpaid, and once more if they go to the Rollover |
| Small prizes spread over hours | Tournament run | the hourly cap holds them back; says how many are still due, once a day per Tournament |
| Spent more than the hourly cap | Tournament run, safety sweep, janitor | refunds, cash-outs, draws or settlement went over it; once a day per job |
| The spend log cannot be written, or has damaged lines | the same jobs | openings, clean-ups and small prizes stop until it can be written; damaged lines are not counted; once a day per job |
| A draw ask failed | Tournament run | `ask_magicblock`, `commit_orao` or `ask_orao` failed (for example a cost over `KEEPER_DRAW_*_MAX_LAMPORTS`), or ORAO's network state is unreadable; once per Tournament and window |

## Dead-keeper monitor

`src/heartbeat.ts`: after each run the keeper GETs a heartbeat URL (a failed ping never stops a run; `<url>/fail` for a failed run). Only the answer `OK` counts as delivered. A URL that is not a web address, status 400 or 404, or the `OK (not found)` healthchecks.io sends with status 200 for an address it does not know, is a wrong address: the run's unit ends as failed until somebody corrects it. Anything else, `OK (rate limited)` and other pages with status 200 included, is an outage: it is logged, and the job keeps its own result. The address is never logged. An external monitor (healthchecks.io) mails both founders when pings stop.

| Env var | Pinged by | Monitor period / grace |
|---|---|---|
| `SWEEP_HEARTBEAT_URL` | the safety sweep | 5 min / 15 min |
| `TOURNAMENT_HEARTBEAT_URL` | the Tournament run (`fail` when a step or a draw ask failed, a small prize stayed unpaid, or an alert was not saved or did not reach the app; the one exception, once alerted, is a winner who gave their USDO account away) | 5 min / 15 min |
| `JANITOR_HEARTBEAT_URL` | the daily janitor | 1 day / 6 h |
| `POOL_HEARTBEAT_URL` | the Table pool repair | 15 min / 45 min |
| `REVEAL_HEARTBEAT_URL` | the Hold'em reveal job (`fail` when a reveal, a timeout claim or a commit stayed due for three runs, a table's bytes did not decode, or the tables could not be read) | 1 min / 5 min |
| `CLOCK_HEARTBEAT_URL` | the table clock (`fail` when a step stayed open for three runs, a Game or a table could not be read, or the rollup gave no table where a step was still open) | 1 min / 5 min |

## Safety sweep

Every five minutes the sweep checks the Games in `GAME_IDS` plus Railcar with two sliced `getMultipleAccounts` calls (2 credits). A missing GameRecord, an expired listing or a changed deploy slot logs `ERROR` with the Game and the commands to fix it. The sweep pings `SWEEP_HEARTBEAT_URL/fail` and exits 1. A listing with 14 days or less left logs `WARN`. If an RPC read fails, the sweep logs one warning, keeps the rest of the report and retries on the next run.

Set `SWEEP_UNLISTED_GAMES` to a comma-separated list of Game program IDs that should stay unregistered or unlisted. It defaults to empty. An upgrade during a current listing still alerts.

`src/safety-sweep-cli.ts` finishes what a Player who left would have finished, then exits. It reads Match heads (a `memcmp` on the account type and a `dataSlice` of the first 320 bytes; the `stage` byte moves with the second side, so `headOf` computes its offset) and handles four cases: an Active Match whose result base's committed Table holds, 10 minutes after the sweep first saw it committed (`finalize`, which settles and closes the Match in one instruction, then `close_match`); a Closed Match 10 minutes after the sweep first saw it (`close_match`); an Open Match nobody joined, or an Active one with no result, past its deadline (`refund_match`, built with the app's `closingAccounts`); and a joined Match with no Assignment once its Game's 5-minute table wait is over (the Game's `refund_untabled`, ticket 58; an Assignment whose start window closed is asked about every run, ticket 59). Candidates come from the database (`open_match_sweep_candidates`) between hourly full scans. A Match the sweep sent to twice and finds in the same state is stuck: it alerts and is retried hourly. Units: `deploy/tesoro-safety-sweep.{service,timer}`.

## Table pool

The sponsor server assigns each joining Player's Match to a table in the join's own transaction, from `table_pool` in Supabase (migrations 0021 and 0023). The server keeps the pool between reads: it claims a table when it sends the join, and the history (webhook or catch-up) frees it one epoch on when the Match settles (`free_table`). A Match that ended without proof it ran (no-show, abandoned, refunded by the Game) leaves the table's epoch unknown, so the table stays out of the pool until a rollup read. `src/table-pool-repair-cli.ts` (`pnpm --filter @tesoro/keeper exec tsx src/table-pool-repair-cli.ts`) is that read: it lists each Game's idle tables with their live epoch (`repairPool`), publishes them, and exits. A claim older than 3 minutes that the rollup shows free is cleared (a join never sent). When a table, an Assignment or the TableConfig could not be read, the run publishes nothing for that Game, so the server goes on with the pool it has, and it fails (`POOL_HEARTBEAT_URL/fail`); a list the rollup did answer is published, an empty one too. A pool not repaired for 6 hours (`KEPT_POOL_SECS`; `table-pool.json` in the state folder holds the times) is replaced by the tables that could be read. `--dry-run` prints what it would publish. Units: `deploy/tesoro-table-pool.{service,timer}` (every 15 minutes).




## Tournament run

`src/tournament-run-cli.ts` reads every Tournament from 1 to the latest and plans its next step from chain state alone (`planTournament`), so a run killed half way resumes on the next timer with nothing repeated. It sends until a Tournament has to wait (at most 40 transactions per Tournament per run), then exits.

| Stage | What the run sends |
|---|---|
| Running, seal grace over | `seal` in batches of up to 18 records, then `finish_seal` |
| Sealed, review over, previous Tournament drawing or later | `request_draw`, alone in its transaction |
| Drawing | the draw step (below) |
| Drawn | `resolve_big` in order; then `pay_small` for every small prize not paid (creating the winner's USDO account: ~0.00204 SOL rent for each new winner, 0.00075 as read on devnet in December 2026, so a big Tournament's payouts spread over several hours of the keeper's cap: at 0.5 SOL about 195 new winners an hour; near the end of the claim window they are paid whatever was spent); a prize a program refuses (a winner who gave their USDO account away) is tried on its own every run, logged as `UNPAID` with its amount and reason and alerted once a day; an RPC failure ends the run's payments and fails the run; after the claim window, `roll_over` |
| Rolled over | `close_tournament` |
| Closed | `close_record` for every TXP record, then `close_shard`; rent goes back to whoever paid it |

The draw step follows `backup-vrf-design.md` "Keeper": consume a valid ORAO answer first (`draw_from_orao`); else ask the current window's provider once (`ask_magicblock` with 30 s or more left in its window, or `commit_orao` then `ask_orao`); `ask_orao` only in the window its seed was committed in, at most once per window (the window last tried is kept in `<KEEPER_STATE_DIR>/tournament-asks.json`; a failure alerts and waits for the next window). Each ask signs its most: `KEEPER_DRAW_MAGICBLOCK_MAX_LAMPORTS` (1,000,000) and `KEEPER_DRAW_ORAO_MAX_LAMPORTS` (3,000,000; an unanswered ORAO request costs 2,758,275 on mainnet), and is refused before sending when that price would pass the hourly cap.

History (migration 0031, `app/src/server/tournament/history.ts`): tesoro_core logs each Tournament step as a plain event, so after each Tournament's steps the run reads that Tournament account's new transactions and stores every event tesoro_core logged (attributed by the runtime's invoke stack) keyed by signature and instruction position, with a cursor per Tournament. Once a Tournament is drawn, its sealed records are copied to `tournament_records`; no `close_record` is sent before that copy exists (so without `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` records are never closed), because "check the draw" needs them after the claim window.

Tests: `src/tournament-run.test.ts` (the planner and the draw step) and `src/tournament-run.litesvm.test.ts` (a whole Tournament against `target/deploy/tesoro_core.so`, killed mid-seal and mid-payout). Its fee-cap restart case runs ORAO's own program: set `ORAO_SO` and `ORAO_NETWORK_STATE_BIN` to ORAO's devnet build and network state (dumped with `solana program dump` / `solana account`; closed source, never committed); without them that case is skipped.

## Daily janitor (03:30 UTC)

`src/janitor-cli.ts [--dry-run] [--only=receipts,pairs]` runs four independent parts once and exits (1 if a part threw): `receipts` (close those older than 14 days), `pairs` (close pair records whose 24 h window ended), `assignments` (close the Assignments a Game's `finalize` did not close, which it does for every Match it settles or refunds: those of Matches tesoro_core refunded directly, and any left from before that upgrade), `listings` (`refresh_listing` for a Listing a stranger's extend broke, with an alert; an alert when the code really changed). All scans are paginated `getProgramAccountsV2` reads with `dataSlice`. Units: `deploy/tesoro-janitor.{service,timer}`.

## Notify cron

Every 5 minutes, `deploy/tesoro-notify-cron.timer` starts `tesoro-notify-cron.service`. It calls the app's `/api/cron/notify` once via `curl` with `Authorization: Bearer $CRON_SECRET` (`CRON_SECRET` and `NOTIFY_CRON_URL` come from `~/.config/tesoro-keeper.env`).

The table operator (`TableConfig.operator` of each Game) may be a separate key: set `KEEPER_OPERATOR_KEYPAIR`. Every operator-only call is signed and paid by it; unset, the keeper key is the operator.

## Admin scripts

`scripts/register-game.ts` (`register_game` + `list_game` of the paid-entry core), `whitelist-tee.ts`, `vanguard-config.ts` and the Railcar scripts take `--keypair <file>`, `--rpc`, `--cluster test|mainnet` (default test) and `--program tesoro_core=<ID>`. Shared parsing is `src/cli-args.ts`.

### Jobs run by hand (`src/admin-cli.ts`)

`pnpm --filter @tesoro/keeper exec tsx src/admin-cli.ts <command> --cluster test|mainnet [--dry-run]`. `--cluster` is required and must match `TESORO_CLUSTER`; an unknown flag prints usage and exits 2 before a key is read. Always `--dry-run` first.

| Command | Run it | Key |
|---|---|---|
| `tables [--game <id>] [--size <n>] [--passes <n>]` | Once per Game at launch, and again only to raise the pool size. Makes the Sponsor and Fuel, then tables up to `--size`. | the Game's `TableConfig.operator` |
| `refill` | When the Sponsor-low alert fires, or weekly. Refills each Game's Sponsor from its Fuel. | the operator |

## Sharing

The keeper imports the app's IDL-based clients (`app/src/games/*/chain.ts`, `app/src/lib/chain/core/*`) and IDL JSON directly, so it cannot drift from them. `tsconfig.json` maps the app's `@/` alias to `../app/src`.

## Table scheduler

The timers never invoke the full `tablesJob` in `src/scheduler-games.ts`. Table-pool repair uses those Game adapters and `repairPool` from `src/scheduler.ts`. The full scheduler covers Trading Duel, Hold'em, Block Burst Live and Vanguard. Per Game it:

1. checks the keeper is the table `operator`, that the Sponsor exists and is delegated (creates it from `KEEPER_<G>_SPONSOR_INIT` lamports if that is set, else alerts) and delegates the configured Fuel;
2. upkeeps every table, one step per table per pass: `release_slot` (tesoro_core's receipt 60 s old), `void_table` (the table's Match was refunded), `commit_table` (dirty, or a result base does not show after 120 s, backed off), `close_seats`/`wipe_seats`, `reset_table` (30 s after the end, only after the end state is stored: `resetMayProceed` lives in the scheduler, the adapters cannot reset a table without it);
3. assigns the oldest joined Matches without an Assignment to Idle, seated tables with a free ring slot. A table is held for an Assignment only until that Assignment's start window closes, so an Assignment whose Match never began frees its table at once and the next Match goes there (its own Match is refunded by `finalize` when the table's epoch moves on, or by tesoro_core's deadline);
4. makes tables while Matches wait: `create_table`, `delegate_table`, `init_seats` (Hold'em, Block Burst, Vanguard), at most `KEEPER_TABLES_CREATE_PER_PASS` (2) new tables per pass and never past `min(KEEPER_<G>_TABLE_CAP, TableConfig.max_tables)`, keeping `KEEPER_<G>_TABLE_SPARE` (1) ready and `KEEPER_<G>_TABLE_MIN` (1) in all;
5. refills the Sponsor from Fuel `KEEPER_<G>_FUEL` (0) by `KEEPER_<G>_FUEL_AMOUNT` (50,000,000, or more when the Sponsor is so low that this would not reach the floor) when it is under `KEEPER_<G>_SPONSOR_FLOOR` (150,000,000);

`<G>` is `DUEL`, `HOLDEM`, `BURST` or `VANGUARD`. Default caps: 20, 20, 50 (Block Burst on devnet), 20. Alerts (mail, via the existing alert manager): not the operator, no Sponsor, Sponsor low and refill failing, cap reached with Matches waiting, a Match without a table for `KEEPER_TABLE_WAIT_SECS` (300) that the keeper could not refund, a table Over for `KEEPER_TABLES_STUCK_OVER_SECS` (1800) or a result unsettled for `KEEPER_TABLES_UNSETTLED_SECS` (12 h). The per-Match hooks (`duel.ts`, `holdem.ts`, `burst.ts`, `vanguard.ts`) only drive a Match on its table; a test (`end-state.test.ts`) fails if one of them commits, assigns, resets or releases. Fast refunds (ticket 35): a joined Match no table took within 5 minutes (`table_kit::TABLE_WAIT_SECS`, mirrored in `scheduler.ts`) is refunded with the Game's `refund_untabled`, after the assignment pass has had its chance; an Assignment whose start window closed with its table still Idle at its epoch is given up with `skip_epoch`, which writes a Draw into the ring so the table's next commit lets `finalize` refund it. The keeper never checks in or plays for a Player. The full scheduler also publishes the tables ready for a Match to `table_pool` (migration 0020, skipped in dry-run), which the sponsor server assigns from when a join is built (ticket 07). `KEEPER_ASSIGN=0` (or `off`) turns off the keeper's own assignment step once the server assigns; the refund steps stay.
