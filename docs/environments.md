# Environments

Tesoro runs as separate deployments, each with its own env. Nothing is shared between them except the repo.

| Deployment | Host | Cluster | Notes |
|---|---|---|---|
| Local | `localhost:3000` | test (default) | `app/.env.local`; the keeper reads it too |
| Test host | `test.playtesoro.com` | test: devnet, Hoodi, HyperEVM testnet, simulated yield | its own Vercel project (or environment); noindex |
| Mainnet | `www.playtesoro.com` (apex redirects) | mainnet: Solana mainnet-beta, Ethereum, HyperEVM mainnet, real yield | switched on launch day; the only indexable host |
| Keeper (test) | VPS user service | test | one keeper per cluster, each with its own keys |
| Keeper (mainnet) | VPS user service | mainnet | separate unit, separate env file, separate keys |

Until launch day `www` keeps serving test mode; set `NEXT_PUBLIC_SITE_URL` on it explicitly (it is the indexable host either way).

## How the app picks its behaviour

- **Cluster.** `TESORO_CLUSTER` (server, keeper) or `NEXT_PUBLIC_TESORO_CLUSTER` (browser), `test` or `mainnet`, default `test`; any other value throws. Set both on a Vercel project (the public one is inlined at build time, so changing it needs a redeploy). All per-cluster values live in `app/src/lib/cluster-settings.ts`.
- **RPC rules.** Test mode has public defaults. Mainnet has none: an unset RPC var throws at boot or at the first use (`app/src/lib/chain/rpc-config.ts`, `app/src/lib/chains.ts`, `app/src/lib/solana-network.ts`, `keeper/src/env.ts`). The server also checks each RPC's genesis hash or chain id against the cluster before any route spends from a server key (`app/src/server/cluster.ts`), so a devnet URL on a mainnet deployment refuses instead of spending.
- **Site URL.** `app/src/lib/site.ts`: `NEXT_PUBLIC_SITE_URL`, else the Vercel production domain, else (production build) `https://test.playtesoro.com` on the test cluster or `https://www.playtesoro.com` on mainnet, else `localhost:3000`. It feeds `metadataBase` (so canonical and Open Graph URLs follow the host), the verify link in emails and the share links. Set it explicitly on every deployment.
- **Indexing.** Only `www.playtesoro.com` is indexable. Any other host serves `robots.txt` with `Disallow: /` and a `noindex, nofollow` robots meta on every page. Share pages (`/spot`, `/win`) are noindex everywhere.
- **Launch stage labels.** The "test mode" footer lines follow the cluster; `NEXT_PUBLIC_LAUNCH_STAGE` (`testnet` or `mainnet`) overrides it, e.g. a mainnet build that is still pre-launch.

## Env matrix

Legend: **R** required, **O** optional, **-** not read. Visibility: **public** ships to the browser (restrict keys by domain or origin), **secret** is server-only. Example shapes only; never commit values.

### Cluster and site

| Var | Visibility | Local | Test host | Mainnet www | Example shape |
|---|---|---|---|---|---|
| `TESORO_CLUSTER` | server | O (`test`) | R `test` | R `mainnet` | `mainnet` |
| `NEXT_PUBLIC_TESORO_CLUSTER` | public | O | R `test` | R `mainnet` | `mainnet` |
| `NEXT_PUBLIC_SITE_URL` | public | O | R | R | `https://test.playtesoro.com` |
| `NEXT_PUBLIC_LAUNCH_STAGE` | public | O | O | O (default follows cluster) | `mainnet` |
| `NEXT_PUBLIC_APP_URL` | public | O | O | O (prefix for links into the app if it moves to its own host) | `https://app.example.com` |
| `NEXT_PUBLIC_DOCS_URL`, `NEXT_PUBLIC_GITHUB_URL`, `NEXT_PUBLIC_X_URL` | public | O | O | O | outbound links, default to `/docs`, the GitHub repo, none |
| `NEXT_PUBLIC_RAILCAR_UNPROMISED_TELLS_FROM_CAR` | public | O | O (the Railcar car number at the upgrade that made later Tells optional; earlier cars' history replays with every Tell) | must be unset (the rule holds from car 0) | `15` |
| `NEXT_PUBLIC_EXTEND_ADVANCE` | public | O | O (`1` once the program has Extend) | O | `1` |
| `NEXT_PUBLIC_DEV_WALLET` | public | O (`1` for the dev wallet) | O (QA only) | must be unset | `1` |
| `NEXT_PUBLIC_MAGICBLOCK_ER_RPC`, `_ER_WS`, `_TEE_RPC`, `_TEE_WS` (server and keeper also read the same names without `NEXT_PUBLIC_`) | public | O | O | O | override of the cluster's MagicBlock URLs, e.g. `https://eu.magicblock.app`; unset uses `cluster-settings.ts` (test: `devnet*.magicblock.app`; mainnet: `us.magicblock.app` ER, `mainnet-tee.magicblock.app` TEE). The TEE validator (`MTEWGuqx...`) is pinned there and has no env override. Bad scheme throws. |
| `VERCEL_PROJECT_PRODUCTION_URL` | set by Vercel | - | automatic | automatic | `tesoro-test.vercel.app` |

### RPC

| Var | Visibility | Local | Test host | Mainnet www | Example shape |
|---|---|---|---|---|---|
| `NEXT_PUBLIC_SOLANA_RPC` | public | O (MagicBlock devnet) | O (default devnet) | R Helius, key restricted to the host | `https://mainnet.helius-rpc.com/?api-key=<key>` |
| `TESORO_BASE_RPC` | secret | O | O | R Helius (server key) | `https://mainnet.helius-rpc.com/?api-key=<key>` |
| `TESORO_GPA_RPC` | secret | O | O | R Helius (must serve `getProgramAccounts`) | same shape |
| `NEXT_PUBLIC_HOODI_RPC` | public | O | O (default publicnode) | - | `https://ethereum-hoodi-rpc.publicnode.com` |
| `NEXT_PUBLIC_ETHEREUM_RPC` | public | - | - | R Alchemy, key restricted to the host | `https://eth-mainnet.g.alchemy.com/v2/<key>` |
| `NEXT_PUBLIC_HYPEREVM_RPC` | public | O (testnet default) | O | R Alchemy HyperEVM | `https://hyperliquid-mainnet.g.alchemy.com/v2/<key>` |
| `NEXT_PUBLIC_WSTETH_VAULT` | public | - | - | R after deploy (Ethereum wstETH vault; the ETH tab says "not available yet" while unset) | `0x…` |
| `NEXT_PUBLIC_LIDO_ZAP` | public | - | - | R after deploy (open with plain ETH) | `0x…` |
| `NEXT_PUBLIC_KHYPE_VAULT` | public | - | - | R after deploy (HyperEVM kHYPE vault) | `0x…` |
| `NEXT_PUBLIC_KINETIQ_ZAP` | public | - | - | R after deploy (open with plain HYPE) | `0x…` |
| `TESORO_SOL_MAINNET_RPC`, `TESORO_ETH_MAINNET_RPC` | secret | O | O | O | name lookups (`.sol`, `.eth`) read mainnet in every deployment; default to public RPCs |
| `TESORO_HLN_API`, `TESORO_HLN_API_KEY` | secret | O | O | O (own key) | Hyperliquid Names lookup |

### Sign-in, data, email, CAPTCHA

| Var | Visibility | Local | Test host | Mainnet www | Example shape |
|---|---|---|---|---|---|
| `NEXT_PUBLIC_PRIVY_APP_ID` | public | O (sign-in off without it) | R | R (its own Privy app, or the same app with both origins allowed) | `cl...` |
| `SUPABASE_URL` | secret | O (waitlist off) | R | R | `https://<ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | secret | O | R | R | `eyJ...` |
| `RESEND_API_KEY` | secret | O | R for keeper alerts and Invites | R | `re_...` |
| `NOTIFY_FROM` | secret | O | R for keeper alerts and Invites | R | `Tesoro <hello@mail.playtesoro.com>` |
| `NOTIFY_SECRET` | secret | O | R for keeper alerts | R (shared with that cluster's keeper) | 32+ random bytes, hex |
| `HELIUS_WEBHOOK_SECRET` | secret | O | R for webhook history | R for webhook history | 32+ random bytes, hex; the `authHeader` of the Helius webhook (route `/api/webhooks/helius`) |
| `HELIUS_WEBHOOK_FINALIZED` | flag | O | `1` only if the webhook delivers finalized transactions | same | unset: delivered rows wait for the catch-up scan to mark them finalized |
| `CRON_SECRET` | secret | O | R for the open-Match cron | R for the open-Match cron | 32+ random bytes, hex; the VPS timer `tesoro-notify-cron` sends it to `/api/cron/notify` every 5 minutes |
| `ALERT_EMAILS` | secret | O | R for keeper alerts | R | `a@x.com,b@y.com`: the founders who get keeper alerts (POST `/api/notify/alert`, `NOTIFY_SECRET`); recipients are never read from a request |
| `ADMIN_WALLETS` | secret | O (empty: `/admin/review` refuses everyone) | R | R | `7zr1...,GXQs...`: base58 wallets (comma separated) allowed to open `/admin/review`; the route checks a wallet-signed request against this list on every call |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | public | O (empty: skipped) | R | R | `0x4AAAAAAA...` |
| `TURNSTILE_SECRET_KEY` | secret | O | R | R | `0x4AAAAAAA...` |

Turnstile is enforced only when both keys are set. Use one Turnstile widget per hostname.

### Server keys (web routes)

Each is the keypair file's JSON array (Solana) or a 0x hex key (EVM). Locally the key files under `~/.config/tesoro/` are the fallback (`TESORO_ORACLE_KEYPAIR`, `TESORO_RELAYER_KEYPAIR`, `TESORO_RELAYER_EVM_ENV` name other file paths); hosts without those files set the secret.

| Var | Visibility | Test host | Mainnet www | Notes |
|---|---|---|---|---|
| `TESORO_RELAYER_SECRET_KEY` | secret | R | R | fee payer of web routes; low balance, no program authority |
| `TESORO_ORACLE_SECRET_KEY` | secret | R | R only if a route needs it | test mode oracle; mainnet reads on-chain feeds |
| `TESORO_RELAYER_EVM_PRIVATE_KEY` | secret | R | R only for relay routes | EVM relayer; the mainnet cluster refuses the top-up and faucet steps |
| `TESORO_HYPE_TOPUP_MAX_PER_HOUR` | secret | O | - | test-mode HYPE drip cap |
| `INVITE_SECRET_KEY` | secret | - | R | the single-purpose Invite key (ADR 0012): base58 or the keypair JSON array. Co-signs `create_account` after a valid code. Its public key is what `set_invite_gate` registers. Never logged. Production-only; needs `SUPABASE_*` for the `invites` table (migration `0003_invites.sql`). No `NEXT_PUBLIC_` variable is needed: the browser never sees the key. |

Never reuse a test key on mainnet. The single-purpose mainnet keys are ticket 36.

### Stopping things

Three switches on the app's web project (server only, optional, off when unset). Set `1` to turn one on. `TESORO_PURCHASES_CLOSED` also takes `true`, `on` and `yes`, is off when empty or `0`, `false`, `off` or `no`, and stops sales on any other value, with a line in the server log. The other two are on only at exactly `1`. Changing one takes a new deployment of the web project; pages that are already open then follow it, because they ask the server. None of them keeps a Player's money in: exits go on under all three.

A page loaded before the release that added a switch does not know it, so release the code well before anyone needs one. With `TESORO_PURCHASES_CLOSED` on, such a page lets the Player's wallet pay for the purchase until it is reloaded. With `TESORO_SPONSOR_PAUSED` on, a page from before exits were exempt asks the Player's wallet to pay for them until it is reloaded.

After the deployment that sets `TESORO_PURCHASES_CLOSED`, check that `GET /api/sponsor/purchases` answers `{"closed":true}`. Until it does, Gemas are still on sale.

| Var | What stops at `1` | What goes on | What it does not do |
|---|---|---|---|
| `TESORO_PURCHASES_CLOSED` | Buying Gemas in our app, whether the relayer or the Player pays the fee. The Wallet and the Buy Gemas sheet say "Buying Gemas is paused for now. You can still cash out." | Entries, open Matches, cash-outs, refunds, claims, new Accounts | `tesoro_core` has no such stop: a direct call to `buy_gemas` still buys. A purchase already handed to the network is not recalled: it lands or expires, and the page says which |
| `TESORO_ENTRIES_CLOSED` | Opening and joining Matches, and boarding cars, in our app | Purchases, open Matches, cash-outs, refunds, claims | A direct call to the programs still enters. Players can still buy Gemas they cannot play with: set `TESORO_PURCHASES_CLOSED` too |
| `TESORO_SPONSOR_PAUSED` | The relayer paying for entries, purchases, new Accounts and profiles | All of it, for a Player who pays the network fee and rent in SOL. The relayer still assigns the table of a joined Match, and still pays for every exit: cash-outs, cancelled Matches, saving a result, refunds, stepping off a car | It closes nothing, and it does not stop the relayer's SOL from being spent: exits go on until the SOL is gone, within the daily limits per wallet and the limits on failed transactions. After that a Player needs SOL for them. `set_sponsor` with `paused` on chain does the same, up to 15 seconds later |

While a page cannot reach our server it buys nothing and enters nothing, also when the switches are off.

### ID check for big prizes (paid entry)

The server runs the ID check and co-signs big-prize claims (`app/src/server/kyc/`, migration `0032_kyc.sql`). Didit is the provider (founders, 2026-12-13). Point a Didit webhook destination at `<site>/api/kyc/webhook` with the event `status.updated`. Unset `KYC_PROVIDER` turns every ID-check route off.

| Var | Visibility | Test host | Mainnet www | Notes |
|---|---|---|---|---|
| `KYC_PROVIDER` | secret | O (`didit`, or `test` for the test double) | R `didit` | `test` is refused on mainnet |
| `DIDIT_ENVIRONMENT` | secret | R with Didit (`sandbox`) | R `live` | the Didit application the key belongs to; `sandbox` is refused on mainnet, and callbacks from the other application are refused |
| `DIDIT_API_KEY` | secret | R with Didit | R | the application's API key (creates sessions, reads decisions) |
| `DIDIT_WORKFLOW_ID` | secret | R with Didit | R | a KYC workflow with ID verification: the person reference comes from the document |
| `DIDIT_WEBHOOK_SECRET` | secret | R with Didit | R | the webhook destination's `secret_shared_key` |
| `KYC_WEBHOOK_SECRET` | secret | R with `test` | - | the test double's callback secret |
| `KYC_NULLIFIER_SECRET` | secret | R | R (its own) | 64 hex characters; keys nullifiers. Changing it is safe |
| `KYC_PERSON_SECRET` | secret | R with Didit | R (its own) | 64 hex characters; keys person references. Never change it: a person verified before and after would count as two |
| `TESORO_KYC_SECRET_KEY` | secret | R | R (its own) | Config `kyc_authority`; holds no SOL (`TESORO_KYC_KEYPAIR` names a file instead) |

### Keeper

The keeper loads `app/.env.local` for any variable its own env leaves unset (local only). On the VPS each unit has its own env file (mode 600).

| Var | Test | Mainnet | Example shape / default |
|---|---|---|---|
| `TESORO_CLUSTER` | R `test` | R `mainnet` | `mainnet` |
| `KEEPER_RPC` (falls back to `TESORO_BASE_RPC`) | O (MagicBlock devnet) | R Helius | `https://mainnet.helius-rpc.com/?api-key=<key>` |
| `KEEPER_GPA_RPC` | O | R Helius | same shape |
| `KEEPER_HOODI_RPC` | O (publicnode) | R: the Ethereum RPC (Alchemy) | `https://eth-mainnet.g.alchemy.com/v2/<key>` |
| `KEEPER_HYPEREVM_RPC` | O (testnet) | R: HyperEVM mainnet (Alchemy) | `https://hyperliquid-mainnet.g.alchemy.com/v2/<key>` |
| `KEEPER_SECRET_KEY` (or `KEEPER_KEYPAIR` file) | R | R | keypair JSON array |
| `KEEPER_EVM_PRIVATE_KEY` (or `KEEPER_EVM_ENV` file) | R | R | 0x hex |
| `KEEPER_KEYS_FROM_ENV` | `1` on hosted | `1` | refuse key files |
| `KEEPER_FUNDER` | O | O | funder keypair file (test top-ups) |
| `NOTIFY_URL` | R for alerts | R for alerts | the same deployment's `https://<host>/api/notify/` (trailing slash); test keeper points at the test host, mainnet keeper at www |
| `NOTIFY_SECRET` | R for alerts | R for alerts | equal to that deployment's `NOTIFY_SECRET` |
| `ALERT_COMMIT_PENDING_SECS` | O (1800) | O | commits pending longer than this raise an alert |
| `ALERT_JOB_FAILS` | O (5) | O | a job that threw this many passes in a row raises an alert |
| `ALERT_JOB_STALE_SECS` | O (1800) | O | a job with no successful run for this long raises an alert |
| `ALERT_REMINDER_SECS` | O (14400) | O | an alert that lasts is repeated at most this often; a "recovered" mail ends it |
| `ALERT_MIN_SOL_KEEPER`, `_ORACLE`, `_RELAYER` | O (0.3 / 0.2 / 0.3) | O | minimum SOL per key |
| `ALERT_MIN_ETH_KEEPER`, `_RELAYER` | O (0.01) | O | minimum native balance of the EVM keys on Ethereum |
| `ALERT_MIN_HYPE_KEEPER`, `_RELAYER` | O (0.05) | O | minimum native balance of the EVM keys on HyperEVM |
| `ALERT_ORACLE_SOL_ADDRESS`, `ALERT_RELAYER_SOL_ADDRESS` | O | R to watch them | public addresses (the keeper payer is always watched) |
| `ALERT_KEEPER_EVM_ADDRESS`, `ALERT_RELAYER_EVM_ADDRESS` | O | R to watch them | `0x...`; the keeper's defaults to the address of `KEEPER_EVM_PRIVATE_KEY` |
| `KEEPER_OPERATOR_KEYPAIR` | O (unset: the keeper key) | R: a separate key file | path of the Table operator key (`TableConfig.operator` of each Game); signs Tables, Sponsor, Fuel and assignment. The app's sponsor server holds the same key as `TESORO_TABLE_OPERATOR_SECRET_KEY` |
| `CRON_SECRET`, `NOTIFY_CRON_URL` | R | R | on the VPS env file: the bearer secret and the full URL the `tesoro-notify-cron` timer calls (`https://www.playtesoro.com/api/cron/notify`) |
| `KEEPER_HEALTH_HOST`, `KEEPER_HEALTH_PORT` | O | O | `127.0.0.1`, `8787` (one keeper per host or a second port) |
| `KEEPER_STATE_DIR` | O | R: separate dir per cluster | `~/.local/state/tesoro-keeper-mainnet` |
| `KEEPER_INTERVAL_SECS` (devnet price writer only), `KEEPER_WATCHDOG_SECS`, `KEEPER_JOB_LIMIT_SECS`, `KEEPER_RPC_TIMEOUT_MS` | O | O | loop timing |
| `KEEPER_MAX_SOL_PER_HOUR`, `KEEPER_MAX_LZ_FEE_SOL`, `KEEPER_MAX_LZ_SOL_PER_HOUR`, `KEEPER_MAX_ETH_PER_HOUR`, `KEEPER_MAX_HYPE_PER_HOUR`, `KEEPER_YIELD_BUDGET_SHARE` | O | review before launch | spend caps |
| `KEEPER_YIELD_*`, `KEEPER_ETH_YIELD_MINS`, `KEEPER_TREASURY_*`, `KEEPER_PRICE_REFRESH_SECS`, `KEEPER_DUEL_END_GRACE_SECS` | O | O | job tuning |

### Tooling

| Var | Used by | Notes |
|---|---|---|
| `ETH_MAINNET_RPC` | `forge test --match-contract WstETHMainnetForkTest` (`contracts/foundry.toml`) | any Ethereum mainnet archive-capable RPC; local only |
| `TESORO_IDL_DIR`, `TESORO_CORE_ID` | scripts and tests | not deployment settings |

## Boot checks

- `TESORO_CLUSTER=mainnet` with `NEXT_PUBLIC_SOLANA_RPC`, `NEXT_PUBLIC_ETHEREUM_RPC` or `NEXT_PUBLIC_HYPEREVM_RPC` unset fails the build or first page load with `<NAME> is not set; mainnet has no default RPC`.
- `TESORO_BASE_RPC` / `TESORO_GPA_RPC` are read per request on the server; unset on mainnet they throw `... mainnet has no default RPC` on the first call.
- A production build prepares and signs big-prize claims only when `TESORO_CLUSTER` or `NEXT_PUBLIC_TESORO_CLUSTER` is set, the two do not disagree, and `TESORO_BASE_RPC` is on that cluster's network.
- On start the server logs `[cluster] ... is Solana mainnet-beta` or refuses spending routes with the genesis it found.

## Hand-off: what the founder does

Agents never touch Vercel, DNS or provider dashboards. The order below keeps `www` untouched until the last step.

1. **Vercel, test host.** Create a second project from the same repo (`Gemstone-Labs/tesoro`, root directory `app`, Node 22), named for example `tesoro-test`, in team `gemstone-labs`. Production branch `main`, so every push to `main` also updates it. Set its env from the Test host column (cluster `test` for both cluster vars, `NEXT_PUBLIC_SITE_URL=https://test.playtesoro.com`, Privy, Supabase, relayer/oracle keys, Resend, Turnstile). Add domain `test.playtesoro.com`. Copy `.vercelignore` behaviour as is.
2. **DNS at GoDaddy (the partner adds it).** Add a `CNAME` record: host `test`, value as shown by Vercel's Domains page for the new project (typically `cname.vercel-dns.com`). No change to `www` or the apex. Vercel issues the certificate once the record resolves.
3. **Supabase.** Decide whether the test host shares the `tesoro-waitlist` database. Recommended: a separate Supabase project for mainnet so test sign-ups and mainnet waitlist/notification data never mix; apply `app/supabase/migrations` to each.
4. **Helius.** Create a mainnet key for the server (`TESORO_BASE_RPC`, `TESORO_GPA_RPC`, `KEEPER_RPC`, `KEEPER_GPA_RPC`; confirm the plan serves `getProgramAccounts`) and a separate browser key (`NEXT_PUBLIC_SOLANA_RPC`) restricted to `www.playtesoro.com`. Keep the keeper's key separate from the web's so rate limits do not couple.
5. **Alchemy.** One app for Ethereum mainnet and one for HyperEVM mainnet (or one app with both networks). Browser keys (`NEXT_PUBLIC_ETHEREUM_RPC`, `NEXT_PUBLIC_HYPEREVM_RPC`) restricted by allowed domain to `www.playtesoro.com`; a server/keeper key for `KEEPER_HOODI_RPC` and `KEEPER_HYPEREVM_RPC`. Any key tied to your own fork test goes in `ETH_MAINNET_RPC` locally only.
6. **Privy.** In the Privy dashboard add `https://test.playtesoro.com` to Allowed origins (and keep `localhost`). Enable Solana mainnet and Ethereum (chain 1) and HyperEVM (999) for the app that serves `www` before launch. Prefer a separate Privy app for mainnet so test accounts do not carry over; its app id goes in the mainnet project's `NEXT_PUBLIC_PRIVY_APP_ID`.
7. **Turnstile.** Add `test.playtesoro.com` (and `www`) as hostnames on the widget, or create one widget per host.
8. **Keeper units.** Start a second keeper unit for mainnet with its own env file and state dir; point each keeper's `NOTIFY_URL` at its own deployment. Keep exactly one keeper per cluster.
9. **Launch day, www to mainnet.**
   1. Programs and mainnet accounts are deployed and initialised (runbook, ticket 37).
   2. In the project that serves `www` set `TESORO_CLUSTER=mainnet`, `NEXT_PUBLIC_TESORO_CLUSTER=mainnet`, the three RPC groups above, mainnet-only keys, `NEXT_PUBLIC_SITE_URL=https://www.playtesoro.com`, and remove `NEXT_PUBLIC_DEV_WALLET`.
   3. Redeploy (the public vars are inlined at build time), then smoke: `/robots.txt` allows crawling, `/play` shows no test-mode footer, server log says `is Solana mainnet-beta`.
   4. Start the mainnet keeper, stop nothing on the test keeper.
   5. Send test-host users a note: their devnet Gemas stay on `test.playtesoro.com`.


## Match history from the Helius webhook (keeper diet ticket 12)

An orchestrator step; needs a Helius key and migration `0020_webhook_tx.sql` applied first.

1. Apply `app/supabase/migrations/0020_webhook_tx.sql` to the cluster's Supabase.
2. Set `HELIUS_WEBHOOK_SECRET` (random, 32+ bytes) in the app project's env and redeploy.
3. In the Helius dashboard create a **Raw** webhook (100 credits) on the cluster's network: account address = the `tesoro_core` program id, transaction type Any, URL `<app host>/api/webhooks/helius`, `authHeader` = the same secret.
4. Before relying on it, check the first real delivery against the assumptions listed at the top of `app/src/server/history/webhook.ts` (body is an array; `meta.innerInstructions` present; `transaction.message.accountKeys` plain strings; `meta.loadedAddresses` for v0; whether it is delivered at confirmed or finalized). Capture the body from the Helius delivery log and replace `app/src/server/history/fixtures/helius-raw-devnet.json`.
5. Set `KEEPER_WEBHOOK_HISTORY=1` in `~/.config/tesoro-keeper.env` and restart the keeper. Its history scan then stops writing the history tables  and a catch-up job runs on boot and every 15 minutes: it stores finalized core transactions the webhook missed, marks delivered rows finalized, and decodes them.
6. Rows that cannot be decoded keep `decode_error` in `webhook_tx`; clear it (`update webhook_tx set decode_error = null where signature = ...`) to retry.

## Final boards from the webhook (keeper diet ticket 23)

An orchestrator step; needs the webhook above running and migration `0025_end_state_missing.sql` applied (after 0013 and 0023). No new env: the route reads base through `TESORO_BASE_RPC`, the keeper catch-up through its own RPC.

When a delivered transaction holds a Game's `finalize` of a won or drawn Match, the route reads base's Table (and Vanguard's Battle) at that slot and stores the public board in `match_end_states`. It keeps a board only when base's Table names that Match and is Over; otherwise it writes a row in `match_end_missing` (reason in the row). A catch-up row gets one more try. A marker never blocks a board: a later capture replaces it. Check: `select game, count(*) from match_end_states where captured_at > now() - interval '1 day' group by 1;` and `select reason, count(*) from match_end_missing group by 1;`.

## Open-Match tracking from the webhook (keeper diet ticket 13; Player emails removed 2026-11-06)

Tesoro sends Players no email. The webhook and its cron only keep the `open_match` table up to date (the keeper's safety sweep reads it). Needs ticket 12's webhook running and migration `0022_notify_webhook.sql` (its `notify_*` column names stay).

1. Apply `app/supabase/migrations/0022_notify_webhook.sql`.
2. Set `CRON_SECRET` in the app project's env and redeploy (the 5-minute cron runs on the VPS: `keeper/deploy/tesoro-notify-cron.timer`, which calls `/api/cron/notify`; the unit keeps its old name).
3. Open, join, extend and the end of a Match are read from the stored webhook transactions: right after a delivery that is finalized, otherwise by the cron once the keeper's catch-up (ticket 12) has marked the row finalized. The cron also prunes old `open_match` rows.
4. A transaction that fails five times keeps `notify_error` in `webhook_tx`; clear it and `notify_attempts` to retry.
