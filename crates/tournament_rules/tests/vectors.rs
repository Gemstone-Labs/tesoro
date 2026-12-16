//! Writes / checks `tests/vectors.json`, which `app/src/lib/tournament/rules.test.ts`
//! replays so the TypeScript rules match these bit for bit. Regenerate by
//! running this test with `WRITE_VECTORS=1` set.
//!
//! The literal expectations in the other test files come from independent
//! sources (the spec's worked example, Python's hashlib); this file only pins
//! parity.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tournament_rules::draw::{draw_window, drawn_point, drawn_point_preimage, Provider};
use tournament_rules::plan::{frozen_prize_money, prize_plan, Prize, PrizeRules, USDO};
use tournament_rules::{public_win_txp, railcar::railcar_txp};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn vectors() -> Value {
    let mut railcar = vec![];
    for seats in 1..=100u32 {
        for placed in 0..=4u32 {
            railcar.push(json!({ "seats": seats, "entryGemas": 1, "placed": placed, "txp": railcar_txp(seats, 1, placed).unwrap() }));
        }
    }

    let launch = PrizeRules {
        grand_bps: 2_500,
        big_count: 10,
        big_bps: 250,
        small_bps: 5_000,
        small_prize: 100 * USDO,
        max_small: 4_096,
    };
    let rule_sets = [
        launch,
        PrizeRules {
            max_small: 1_000,
            ..launch
        },
        PrizeRules {
            grand_bps: 4_000,
            big_count: 4,
            big_bps: 500,
            small_bps: 4_000,
            small_prize: 50 * USDO,
            max_small: 2_000,
        },
        PrizeRules {
            grand_bps: 10_000,
            big_count: 0,
            big_bps: 0,
            small_bps: 0,
            small_prize: USDO,
            max_small: 0,
        },
        PrizeRules {
            small_bps: 4_999,
            ..launch
        },
        PrizeRules {
            big_count: 11,
            big_bps: 200,
            small_bps: 5_300,
            ..launch
        },
        PrizeRules {
            small_prize: USDO - 1,
            ..launch
        },
        PrizeRules {
            max_small: 4_097,
            ..launch
        },
    ];
    let amounts = [
        0,
        1,
        199_990_000,
        170_000 * USDO,
        300_000 * USDO,
        300_001 * USDO,
        123_456_789_012,
        u64::MAX / 2,
    ];
    let mut plans = vec![];
    for rules in &rule_sets {
        for (frozen, total_txp) in amounts.iter().flat_map(|f| [(*f, 10_000_000u64), (*f, 0)]) {
            let result = match prize_plan(frozen, total_txp, rules) {
                Ok(p) => {
                    let probes = [
                        ("grand", Prize::Grand),
                        ("big", Prize::Big(0)),
                        ("big", Prize::Big(9)),
                        ("big", Prize::Big(10)),
                        ("small", Prize::Small(0)),
                        ("small", Prize::Small(p.small_count.saturating_sub(1))),
                        ("small", Prize::Small(p.small_count)),
                    ];
                    let numbers: Vec<Value> = probes
                        .iter()
                        .map(|(kind, prize)| {
                            let index = match prize {
                                Prize::Grand => 0,
                                Prize::Big(j) => u32::from(*j),
                                Prize::Small(k) => *k,
                            };
                            json!({ "kind": kind, "index": index, "number": p.number(*prize) })
                        })
                        .collect();
                    json!({ "grand": p.grand.to_string(), "bigEach": p.big_each.to_string(), "bigCount": p.big_count, "smallPrize": p.small_prize.to_string(), "smallCount": p.small_count, "remainder": p.remainder.to_string(), "numbers": numbers })
                }
                Err(e) => json!({ "error": format!("{e:?}") }),
            };
            plans.push(json!({
                "frozen": frozen.to_string(),
                "totalTxp": total_txp.to_string(),
                "rules": { "grandBps": rules.grand_bps, "bigCount": rules.big_count, "bigBps": rules.big_bps, "smallBps": rules.small_bps, "smallPrize": rules.small_prize.to_string(), "maxSmall": rules.max_small },
                "plan": result,
            }));
        }
    }

    let mut drawn_points = vec![];
    for seed in 0..40u8 {
        let program: [u8; 32] = Sha256::digest([b'p', seed]).into();
        let randomness: [u8; 32] = Sha256::digest([b'r', seed]).into();
        let tournament = u64::from(seed) * 7 + 1;
        let prize = u32::from(seed) * 97;
        let attempt = u32::from(seed % 4);
        let total = [0u64, 1, 2, 500, 10_000_000, u64::MAX][usize::from(seed) % 6];
        let pre = drawn_point_preimage(&program, tournament, &randomness, prize, attempt);
        let digest: [u8; 32] = Sha256::digest(pre).into();
        drawn_points.push(json!({
            "programId": hex(&program), "tournament": tournament.to_string(), "randomness": hex(&randomness),
            "prize": prize, "attempt": attempt, "totalTxp": total.to_string(),
            "preimage": hex(&pre), "point": drawn_point(&digest, total).map(|p| p.to_string()),
        }));
    }

    let mut frozen = vec![];
    for pool in [0u64, 1, 150_000 * USDO, 200_000 * USDO, u64::MAX] {
        for rollover in [0u64, 20_000 * USDO, u64::MAX] {
            for total_txp in [0u64, 1, 10_000_000, u64::MAX] {
                for cap in [1u64, 19_000, 20_000] {
                    frozen.push(json!({
                        "pool": pool.to_string(), "rollover": rollover.to_string(), "totalTxp": total_txp.to_string(),
                        "maxPayoutPerTxp": cap.to_string(), "frozen": frozen_prize_money(pool, rollover, total_txp, cap).to_string(),
                    }));
                }
            }
        }
    }

    let mut draw_windows = vec![];
    for elapsed in [
        -1i64,
        0,
        149,
        150,
        3_599,
        3_600,
        4_199,
        4_200,
        4_349,
        4_350,
        4_950,
        86_399,
        1 << 40,
        i64::MAX,
    ] {
        for backup in [false, true] {
            let window = draw_window(elapsed, backup).map(|w| {
                let provider = match w.provider {
                    Provider::MagicBlock => "magicblock",
                    Provider::Orao => "orao",
                };
                json!({ "index": w.index.to_string(), "provider": provider, "end": w.end.to_string() })
            });
            draw_windows.push(
                json!({ "elapsed": elapsed.to_string(), "backup": backup, "window": window }),
            );
        }
    }

    // ORAO's 64-byte answer becomes the draw's 32-byte randomness by sha256.
    let orao_inputs: Vec<Value> = (0..4u8)
        .map(|seed| {
            let mut answer = [0u8; 64];
            answer[..32].copy_from_slice(&Sha256::digest([b'o', seed, 0]));
            answer[32..].copy_from_slice(&Sha256::digest([b'o', seed, 1]));
            json!({ "answer": hex(&answer), "randomness": hex(&Sha256::digest(answer)) })
        })
        .collect();

    // Include values above JavaScript's safe integer range, both as TXP and as a start.
    let mut digest = [0u8; 32];
    let mut start = 0u64;
    let mut records = vec![];
    let mut digests = vec![json!({ "records": records, "digest": hex(&digest) })];
    for (i, txp) in [500, (1u64 << 54) + 1, 100].into_iter().enumerate() {
        let account: [u8; 32] = Sha256::digest([b'r', i as u8]).into();
        let pre = tournament_rules::draw::record_preimage(&digest, &account, start, txp);
        digest = Sha256::digest(pre).into();
        records.push(
            json!({ "account": hex(&account), "start": start.to_string(), "txp": txp.to_string() }),
        );
        digests.push(json!({ "records": records, "digest": hex(&digest) }));
        start += txp;
    }

    let wins: Vec<Value> = [1u64, 5, 10]
        .iter()
        .map(|e| json!({ "entryGemas": e, "txp": public_win_txp(*e) }))
        .collect();
    json!({ "wins": wins, "railcar": railcar, "plans": plans, "frozen": frozen, "drawnPoints": drawn_points, "drawWindows": draw_windows, "oraoInputs": orao_inputs, "recordsDigest": digests })
}

#[test]
fn vectors_json_is_current() {
    let json = serde_json::to_string(&vectors()).unwrap();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors.json");
    if std::env::var("WRITE_VECTORS").is_ok() {
        std::fs::write(path, &json).unwrap();
    } else {
        let on_disk =
            std::fs::read_to_string(path).expect("vectors.json missing; run with WRITE_VECTORS=1");
        assert!(
            on_disk == json,
            "vectors.json is stale; rerun with WRITE_VECTORS=1"
        );
    }
}
