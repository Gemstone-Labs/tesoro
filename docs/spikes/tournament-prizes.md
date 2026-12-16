# Tournament prizes over four weeks

Ana buys 5 Gemas at launch. The Pool gets 4.25 USDO after the assumed 15% Purchase Fee. She plays one Gema each week for four weeks. If she loses all four Matches she has no TXP and cannot win. Across all 1,237 launch buyers like Ana, about 25 receive a payout with 100 USDO prizes and 91 with 25 USDO prizes. A single automatic win pays her 100 or 25 USDO before cash-out. The keeper pays to send it.

**Recommend 25 USDO** to reach more Players. Keep 25% grand, ten big prizes of 2.5% each, 50% automatic, 4,096 automatic prizes maximum and the 0.019 USDO/TXP cap. Launch reaches 3.2 times as many people for 150 USDO more distributed from the same funding. Most 5 Gema buyers still receive nothing. Confirm the keeper can finish during the claim window and budget for missing token accounts before adopting this proposal. No live setting changed.

## Who gets paid

Each pair reads **100 → 25 USDO**. The first table gives the chance of at least one payout for buyers entering in the first week of each window, including those who earned zero TXP. Everyone in this table gets four weeks to play.

| Window | 5 Gemas | 10 Gemas | 20 Gemas | 50 Gemas |
|---|---:|---:|---:|---:|
| Launch, weeks 1–4 | 1.99% → 7.37% | 3.50% → 12.58% | 7.27% → 24.71% | 16.95% → 49.54% |
| Steady, weeks 5–8 | 1.96% → 7.22% | 3.59% → 12.93% | 7.34% → 24.95% | 16.95% → 49.83% |
| Promotion, weeks 10–13 | 1.94% → 7.30% | 3.37% → 12.46% | 7.13% → 24.51% | 16.61% → 49.70% |

Distinct payees by original purchase include everyone with a balance at the start and all later arrivals. Counts are rounded means. A repeat payee received two or more prizes during that window.

| Window | 5 | 10 | 20 | 50 | All distinct (central 90% of draws) | Repeat payees |
|---|---:|---:|---:|---:|---:|---:|
| Launch | 36 → 135 | 68 → 245 | 151 → 518 | 338 → 1,013 | 593 (583–603) → 1,911 (1,885–1,936) | 38 → 400 |
| Steady | 42 → 157 | 83 → 303 | 148 → 522 | 341 → 1,095 | 613 (604–622) → 2,076 (2,050–2,103) | 27 → 310 |
| Promotion | 58 → 219 | 110 → 409 | 233 → 822 | 542 → 1,730 | 943 (931–954) → 3,180 (3,143–3,215) | 49 → 550 |

## Funding and keeper work

USDO paid is gross, before any Cash-out Fee. Each plan carries its own Rollover through all 13 weeks including week 9. At launch, 202,600 Gemas bought contribute 172,210 USDO. With 25 USDO prizes, 118,283 goes to Players and 53,927 remains. Smaller increments leave less unallocated.

| Window | Opening Rollover | Paid | Ending Rollover | Automatic payout transactions | Estimated fees in SOL |
|---|---:|---:|---:|---:|---:|
| Launch | 0 → 0 | 118,133 → 118,283 | 54,077 → 53,927 | 149 → 593 | 0.000745 → 0.002965 |
| Steady | 54,077 → 53,927 | 119,818 → 120,043 | 40,947 → 40,572 | 152 → 602 | 0.000760 → 0.003010 |
| Promotion | 37,661 → 37,261 | 190,258 → 190,333 | 37,633 → 37,158 | 240 → 953 | 0.001200 → 0.004765 |

The keeper's offline packer fits four distinct recipients per transaction. Round up each week and assume one signature at 5,000 lamports per transaction. These are incremental payment costs. Sealing, randomness and closure work are shared. Excludes retries, priority fees, infrastructure and account creation. If 100 winners lack USDO accounts, at an illustrative 0.00204 SOL each the keeper also fronts 0.204 SOL, far more than the transaction fees. Repeated recipients may pack more tightly.

## Where the settings matter

| Frozen USDO | Grand | Each of ten ID-checked big prizes | Automatic prizes at 100 → 25 | Payment transactions |
|---|---:|---:|---:|---:|
| 1,000 | 250 | 25 | 5 × 100 → 20 × 25 | 2 → 5 |
| 170,000 | 42,500 | 4,250 | 850 × 100 → 3,400 × 25 | 213 → 850 |
| 220,000 | 55,000 | 5,500 | 1,100 × 100 → 4,096 × 26 | 275 → 1,024 |

At 1,000 an automatic 100 pays four times the ID-checked big prize. Moving to 25 gives parity. Where at least one automatic prize fits, inversion still occurs below 1,000 with 25, or below 4,000 with 100. At 170,000 with 10 million TXP the cap permits 190,000. Both plans promise the full 170,000. With 25, the 4,096th prize fits at 204,800 and the 4,097th would fit at 204,850. The planner holds the count fixed and grows awards in whole USDO. At 220,000 that leaves 3,504 for Rollover. With 100 the corresponding count thresholds are 819,200 and 819,400.

## Reproduce

From the paid-entry checkout run

```sh
keeper/node_modules/.bin/tsx app/scripts/prize-comparison.mts
(cd keeper && node_modules/.bin/tsx scripts/measure-prizes.mts)
(cd app && pnpm exec vitest run src/lib/tournament/distribution.test.ts)
```

The script prints means and empirical 5th and 95th percentiles. It uses the app's live planner and public Match simulator. Seed 3 fixes purchases and Matches. Each Player buys once, uniformly across 5, 10, 20 and 50, and plays 30% of remaining Gemas weekly rounded down with a one Gema minimum while funded. Skill weights range from 0.35 to 0.65. There are 5,000 new buyers at launch, 6,000 in week 10 and 1,500 otherwise.

Each of 500 trials uses the same weekly random points for overlapping prize numbers in both plans, sampled uniformly over TXP in place of live randomness. Assume one Account per person, no exclusions, successful ID claims, timely automatic payments and Rollover available by the next draw. Grand and big hits on an already awarded ID in the same Tournament roll over without redraw (0.05–0.07 skipped prizes per four weeks on average). Automatic prizes can repeat. Unpaid prizes after the claim window would increase Rollover. The ranges capture draw variability only. Different spending, skill, repeat purchases, claim rates or game mix could change reach materially.
