//! A decision is final before anyone can know what it leads to.
//!
//! A bet, call or check that closes a street only records the decision. The next cards, or both
//! hands and the winner, are shown by a separate step in a later rollup slot. So nothing a Player
//! can put in the transaction of their own decision, and nothing they can simulate, tells them how
//! the decision turns out.
//!
//! The first tests say what the public table may show right after a decision that closes a
//! street; the rest are about `reveal`, the step that shows the cards.

use super::*;
use holdem::HoldemError as E;
use holdem::{eval::eval7, GameMatch, NO_CARD, NO_WINNER};
use solana_sdk::instruction::InstructionError;
use solana_sdk::transaction::TransactionError;

/// How a transaction ended: `None` when it landed, else the instruction that failed and its code.
fn fate(r: Result<(), Failed>) -> Option<(u8, u32)> {
    match r {
        Ok(()) => None,
        Err(e) => match &e.err {
            TransactionError::InstructionError(index, InstructionError::Custom(code)) => {
                Some((*index, *code))
            }
            other => panic!("unexpected error {other:?}\n{:?}", e.meta.logs),
        },
    }
}

/// The public Match with the Players' keys blanked, so two Matches can be compared field by field.
fn public_state(env: &Env) -> GameMatch {
    GameMatch {
        players: [APk::default(); 2],
        signers: [APk::default(); 2],
        ..env.table().game
    }
}

/// Which seat holds the better hand at a showdown of `hand`, or `None` for a split pot.
fn better_seat(hand: &Hand) -> Option<usize> {
    let score = |seat: usize| {
        let mut seven = [0u8; 7];
        seven[..2].copy_from_slice(&hand.holes[seat]);
        seven[2..].copy_from_slice(&hand.board);
        eval7(&seven)
    };
    match score(0).cmp(&score(1)) {
        std::cmp::Ordering::Greater => Some(0),
        std::cmp::Ordering::Less => Some(1),
        std::cmp::Ordering::Equal => None,
    }
}

/// Hand one dealt so that seat `winner` holds the better hand, with Ben in seat 0 on 1,800 Chips
/// and Ana in seat 1 on 1,200, blinds posted, Ben to act. The cards are checked against the public
/// derivation, never read from the table.
fn ana_short_stacked(winner: usize) -> Env {
    for answer in 1..=40u8 {
        let mut env = live();
        let randomness = [answer; 32];
        let secrets = env.deal_hand(randomness).expect("deal");
        if better_seat(&env.expected_hand(secrets, randomness, 0)) != Some(winner) {
            continue;
        }
        let g = env.table().game;
        assert_eq!(
            (g.to_act, g.bets),
            (0, [25, 50]),
            "Ben, on the button, acts"
        );
        env.patch_table(|t| t.game.stacks = [1_775, 1_150]);
        return env;
    }
    panic!("no deal in 40 gave seat {winner} the better hand");
}

/// Ben moves all-in for 1,800.
fn ben_shoves(env: &mut Env) {
    env.act(0, Action::Raise { to: 1_800 }).expect("all-in");
    assert_eq!(env.table().game.to_act, 1, "Ana to act");
}

#[test]
fn a_check_that_closes_the_street_shows_no_card() {
    let (mut env, _, _) = dealt();
    let first = usize::from(env.table().game.to_act);
    env.act(first, Action::Call).expect("limp");
    env.act(1 - first, Action::Check).expect("check");
    let g = env.table().game;
    assert_eq!(
        g.board, [NO_CARD; 5],
        "the flop is not shown by the check that closes the street"
    );
    assert_eq!(
        g.phase,
        holdem::PHASE_PREFLOP,
        "the street has not moved on"
    );
    assert_eq!(g.hand_no, 1);
}

#[test]
fn a_called_all_in_shows_no_board_no_hand_and_no_winner() {
    for winner in [0, 1] {
        let mut env = ana_short_stacked(winner);
        ben_shoves(&mut env);
        env.act(1, Action::Call).expect("call");
        let t = env.table();
        let g = t.game;
        assert_eq!(g.board, [NO_CARD; 5], "no board card");
        assert!(!g.last_showdown, "no showdown yet");
        assert_eq!(g.last_shown, [[NO_CARD; 2]; 2], "no hole card");
        assert_eq!(
            (g.status, g.winner, g.hand_no),
            (holdem::STATUS_LIVE, NO_WINNER, 1),
            "the Match and the hand are still on"
        );
        assert_eq!(
            g.stacks[0] + g.stacks[1] + g.committed[0] + g.committed[1],
            3_000
        );
        assert_eq!(g.committed[1], 1_200, "Ana's Chips are in the pot");
        assert_eq!(g.stacks[1], 0, "and nobody has been paid from it");
        assert!(g.stacks[0] <= 600, "Ben holds at most his uncalled Chips");
        assert_eq!(
            (t.phase, t.seats_open, t.commit.tries),
            (holdem::TABLE_LIVE, true, 0),
            "nothing is wiped or committed"
        );
        assert!(
            env.hole(0).dealt && env.hole(1).dealt,
            "the cards stay in the seats"
        );
        let (_, slot) = t.ring.find(&env.tmatch, 0).expect("slot");
        assert_eq!(
            slot.state,
            table_kit::SLOT_RESERVED,
            "no result in the ring"
        );
    }
}

#[test]
fn the_table_after_a_called_all_in_is_the_same_whoever_holds_the_better_hand() {
    let mut seen = vec![];
    for winner in [0, 1] {
        let mut env = ana_short_stacked(winner);
        ben_shoves(&mut env);
        let shove_cu = env.last_cu;
        env.act(1, Action::Call).expect("call");
        seen.push((public_state(&env), shove_cu, env.last_cu));
    }
    assert_eq!(
        seen[0].1, seen[1].1,
        "the all-in costs the same compute in both Matches"
    );
    assert_eq!(seen[0].0, seen[1].0, "the public Match after the call");
    assert_eq!(seen[0].2, seen[1].2, "the compute the call used");
}

#[test]
fn a_called_all_in_cannot_be_taken_back_by_an_instruction_that_fails_only_when_it_loses() {
    // Ana calls and adds a second instruction of the program's own to the same transaction.
    // Whether that transaction lands must not depend on who holds the better hand.
    let mut fates = vec![];
    for winner in [0, 1] {
        let mut env = ana_short_stacked(winner);
        ben_shoves(&mut env);
        let before = (bytes_of(&env.table()), env.hole(0).cards, env.hole(1).cards);
        let (ana, ana_key) = env.person_of(1);
        let secret = env.fresh_secret();
        let ixs = [
            env.act_ix(ana_key, Action::Call),
            env.contribute_ix(1, secret),
        ];
        let fate = fate(env.send(&ixs, &ana, &[]));
        if fate.is_some() {
            assert_eq!(
                (bytes_of(&env.table()), env.hole(0).cards, env.hole(1).cards),
                before,
                "a refused transaction leaves the table as it was"
            );
        }
        fates.push(fate);
    }
    assert_eq!(
        fates[0], fates[1],
        "the call landed or not depending on the cards: [Ben has the better hand, Ana has it], as (failed instruction, code)"
    );
}

#[test]
fn what_a_later_instruction_fails_with_does_not_say_who_won_the_all_in() {
    // All-in, call and one more move in a single transaction: the code the last one fails with
    // must be the same whoever holds the better hand.
    let mut fates = vec![];
    for winner in [0, 1] {
        let mut env = ana_short_stacked(winner);
        let (ben, ben_key) = env.person_of(0);
        let (ana, ana_key) = env.person_of(1);
        let ixs = [
            env.act_ix(ben_key, Action::Raise { to: 1_800 }),
            env.act_ix(ana_key, Action::Call),
            env.act_ix(ben_key, Action::Check),
        ];
        let fate = fate(env.send(&ixs, &ben, &[&ana]));
        assert_eq!(
            fate.map(|f| f.0),
            Some(2),
            "the third instruction is refused"
        );
        fates.push(fate);
    }
    assert_eq!(
        fates[0], fates[1],
        "the error says who won: [Ben has the better hand, Ana has it], as (failed instruction, code)"
    );
}

#[test]
fn a_deal_that_leaves_a_blind_all_in_shows_no_hand_and_no_winner() {
    // Seat 1's last 25 Chips are its blind and seat 0 has matched them: no decision is left in the
    // hand. The deal still only deals.
    let mut env = live();
    env.patch_table(|t| {
        t.game.stacks = [2_950, 0];
        t.game.bets = [25, 25];
        t.game.committed = [25, 25];
    });
    env.deal_hand([9; 32]).expect("deal");
    let t = env.table();
    let g = t.game;
    assert!(!g.last_showdown, "no showdown inside the deal");
    assert_eq!(g.last_shown, [[NO_CARD; 2]; 2], "no hole card");
    assert_eq!(g.board, [NO_CARD; 5], "no board card");
    assert_eq!(
        (g.status, g.winner, g.hand_no, g.phase),
        (holdem::STATUS_LIVE, NO_WINNER, 1, holdem::PHASE_PREFLOP),
        "the hand is dealt and not decided"
    );
    assert_eq!(g.committed, [25, 25], "the pot is not paid");
    assert!(env.hole(0).dealt && env.hole(1).dealt);
    assert_eq!((t.phase, t.commit.tries), (holdem::TABLE_LIVE, 0));
}

impl Env {
    /// `secs` later, in a later slot.
    fn later(&mut self, secs: i64) {
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.slot += 1;
        clock.unix_timestamp += secs;
        self.now = clock.unix_timestamp;
        self.svm.set_sysvar(&clock);
    }

    /// The first to act limps and the other checks: preflop betting is closed.
    fn close_preflop(&mut self) {
        let first = usize::from(self.table().game.to_act);
        self.act(first, Action::Call).expect("limp");
        self.act(1 - first, Action::Check).expect("check");
    }
}

#[test]
fn a_reveal_is_refused_in_the_slot_of_the_decision_and_shows_the_flop_in_a_later_one() {
    let (mut env, secrets, randomness) = dealt();
    let want = env.expected_hand(secrets, randomness, 0);
    env.close_preflop();
    let closed = env.table().game;
    assert!(closed.reveal_owed);
    assert_eq!(closed.board, [NO_CARD; 5]);
    assert_eq!(
        custom_code(&env.reveal().unwrap_err()),
        dcode(E::RevealTooSoon)
    );
    assert_eq!(env.table().game, closed, "a refused reveal changes nothing");
    env.next_slot();
    env.reveal().expect("reveal in a later slot");
    let g = env.table().game;
    assert!(!g.reveal_owed);
    assert_eq!(g.phase, holdem::PHASE_FLOP);
    assert_eq!(&g.board[..3], &want.board[..3]);
    assert_eq!(&g.board[3..], &[NO_CARD; 2]);
    assert_eq!(
        g.to_act,
        1 - g.dealer,
        "the big blind acts first after the flop"
    );
    assert_eq!(g.bets, [0, 0]);
}

#[test]
fn a_decision_and_its_reveal_never_share_a_transaction() {
    let mut fates = vec![];
    for winner in [0, 1] {
        let mut env = ana_short_stacked(winner);
        ben_shoves(&mut env);
        env.next_slot();
        let before = bytes_of(&env.table());
        let (ana, ana_key) = env.person_of(1);
        let ixs = [env.act_ix(ana_key, Action::Call), env.reveal_ix(ana_key)];
        let fate = fate(env.send(&ixs, &ana, &[]));
        assert_eq!(fate, Some((1, dcode(E::RevealTooSoon))));
        assert_eq!(bytes_of(&env.table()), before);
        fates.push((fate, env.last_cu));
    }
    assert_eq!(
        fates[0], fates[1],
        "same refusal and same compute for both deals"
    );
}

#[test]
fn a_called_all_in_is_decided_by_a_reveal_in_a_later_slot_which_commits_the_result() {
    for winner in [0, 1] {
        let mut env = ana_short_stacked(winner);
        ben_shoves(&mut env);
        env.act(1, Action::Call).expect("call");
        assert!(env.table().game.reveal_owed);
        env.next_slot();
        env.reveal().expect("reveal");
        let t = env.table();
        let g = t.game;
        assert!(g.last_showdown && !g.reveal_owed);
        assert_eq!(g.last_result as usize, winner);
        assert_eq!(g.last_pot, 2_400);
        assert_ne!(g.last_board, [NO_CARD; 5]);
        if winner == 0 {
            // Ben had Ana covered: the Match is over, saved and wiped by the reveal itself.
            assert_eq!((g.status, g.winner), (holdem::STATUS_OVER, 0));
            assert_eq!(g.stacks, [3_000, 0]);
            assert_eq!(
                (t.phase, t.dirty, t.seats_open, t.commit.tries),
                (holdem::TABLE_OVER, false, false, 1)
            );
            assert!(env.hole(0).is_blank() && env.hole(1).is_blank());
            assert!(called(&env, litesvm_magic_stub::magic_program()));
        } else {
            assert_eq!((g.status, g.winner), (holdem::STATUS_LIVE, NO_WINNER));
            assert_eq!(g.stacks[0] + g.committed[0], 600);
            assert_eq!(g.stacks[1] + g.committed[1], 2_400);
            assert_eq!((g.hand_no, g.phase), (2, SHUFFLE));
            assert!(!env.hole(0).dealt && !env.hole(1).dealt);
        }
    }
}

#[test]
fn while_a_reveal_is_owed_nobody_acts_and_no_clock_runs() {
    let (mut env, _, _) = dealt();
    env.close_preflop();
    let closed = env.table().game;
    for seat in 0..2 {
        for action in [Action::Check, Action::Call, Action::Fold] {
            assert_eq!(
                custom_code(&env.act(seat, action).unwrap_err()),
                dcode(E::RevealOwed)
            );
        }
    }
    let secret = env.fresh_secret();
    assert_eq!(
        custom_code(&env.contribute(0, secret).unwrap_err()),
        dcode(E::WrongPhase)
    );
    assert_eq!(custom_code(&env.deal().unwrap_err()), dcode(E::WrongPhase));
    // An hour with nobody sending the reveal: still nobody is timed out.
    env.later(3_600);
    assert_eq!(
        custom_code(&env.claim_timeout().unwrap_err()),
        dcode(E::RevealOwed)
    );
    assert_eq!(env.table().game, closed);
    assert_eq!(env.table().game.missed, [0, 0]);
}

#[test]
fn a_late_reveal_gives_the_next_player_a_full_turn_and_no_miss() {
    let (mut env, _, _) = dealt();
    env.close_preflop();
    env.later(25);
    env.reveal().expect("reveal");
    let g = env.table().game;
    assert_eq!(
        g.deadline,
        env.now + holdem::engine::TURN_SECS,
        "the 30 seconds start when the reveal lands"
    );
    assert_eq!(g.missed, [0, 0]);
    env.later(holdem::engine::TURN_SECS);
    assert_eq!(
        custom_code(&env.claim_timeout().unwrap_err()),
        dcode(E::NotTimedOut)
    );
    env.later(1);
    env.claim_timeout()
        .expect("the turn is over 31 seconds after the reveal");
    assert_eq!(env.table().game.missed[usize::from(g.to_act)], 1);
}

#[test]
fn a_reveal_with_nothing_owed_is_refused() {
    let mut env = live();
    env.next_slot();
    assert_eq!(
        custom_code(&env.reveal().unwrap_err()),
        dcode(E::NothingToReveal),
        "during the shuffle"
    );
    env.deal_hand([7; 32]).expect("deal");
    env.next_slot();
    assert_eq!(
        custom_code(&env.reveal().unwrap_err()),
        dcode(E::NothingToReveal),
        "with a Player to act"
    );
    env.close_preflop();
    env.next_slot();
    env.reveal().expect("reveal");
    env.next_slot();
    assert_eq!(
        custom_code(&env.reveal().unwrap_err()),
        dcode(E::NothingToReveal),
        "a second time"
    );
}

#[test]
fn a_timeout_check_that_closes_the_street_owes_a_reveal_too() {
    let (mut env, secrets, randomness) = dealt();
    let want = env.expected_hand(secrets, randomness, 0);
    let first = usize::from(env.table().game.to_act);
    env.act(first, Action::Call).expect("limp");
    // The big blind lets the clock run out: checked by the clock, which closes the street.
    env.later(holdem::engine::TURN_SECS + 1);
    env.claim_timeout().expect("timeout");
    let g = env.table().game;
    assert!(g.reveal_owed);
    assert_eq!(g.board, [NO_CARD; 5]);
    assert_eq!(g.missed[1 - first], 1);
    assert_eq!(
        custom_code(&env.reveal().unwrap_err()),
        dcode(E::RevealTooSoon)
    );
    env.next_slot();
    env.reveal().expect("reveal");
    assert_eq!(&env.table().game.board[..3], &want.board[..3]);
}

#[test]
fn a_blind_all_in_is_shown_down_by_a_reveal_after_the_deal() {
    let mut env = live();
    env.patch_table(|t| {
        t.game.stacks = [2_950, 0];
        t.game.bets = [25, 25];
        t.game.committed = [25, 25];
    });
    env.deal_hand([9; 32]).expect("deal");
    assert!(env.table().game.reveal_owed);
    assert_eq!(
        custom_code(&env.reveal().unwrap_err()),
        dcode(E::RevealTooSoon),
        "not in the slot of the deal"
    );
    env.next_slot();
    env.reveal().expect("reveal");
    let g = env.table().game;
    assert!(g.last_showdown);
    assert_eq!(g.last_pot, 50);
    assert_eq!(
        g.stacks[0] + g.stacks[1] + g.committed[0] + g.committed[1],
        3_000
    );
}

#[test]
fn nothing_sent_in_the_slot_of_a_called_all_in_depends_on_the_cards() {
    // All-in, call and one more instruction, all in one transaction, for every instruction a
    // caller could add: the same refusal and the same compute whoever holds the better hand.
    type Extra = fn(&Env, APk) -> Instruction;
    let extras: [(&str, Extra); 5] = [
        ("act", |env, key| env.act_ix(key, Action::Check)),
        ("reveal", |env, key| env.reveal_ix(key)),
        ("claim_timeout", |env, key| env.timeout_ix(key)),
        ("contribute_entropy", |env, _| {
            env.contribute_ix(0, [0x33; 32])
        }),
        ("deal", |env, _| env.deal_ix()),
    ];
    for (name, extra) in extras {
        let mut seen = vec![];
        for winner in [0, 1] {
            let mut env = ana_short_stacked(winner);
            env.next_slot();
            let (ben, ben_key) = env.person_of(0);
            let (ana, ana_key) = env.person_of(1);
            let ixs = [
                env.act_ix(ben_key, Action::Raise { to: 1_800 }),
                env.act_ix(ana_key, Action::Call),
                extra(&env, ben_key),
            ];
            // `deal` names the harness's own caller, who signs then too.
            let oracle = env.oracle.insecure_clone();
            let oracle_key = oracle.pubkey();
            let oracle_signs = ixs[2]
                .accounts
                .iter()
                .any(|m| m.is_signer && m.pubkey == oracle_key);
            let mut signers = vec![&ana];
            if oracle_signs {
                signers.push(&oracle);
            }
            let fate = fate(env.send(&ixs, &ben, &signers));
            assert_eq!(fate.map(|f| f.0), Some(2), "{name} is refused");
            seen.push((fate, env.last_cu));
        }
        assert_eq!(seen[0], seen[1], "{name} after the call");
    }
}

#[test]
fn the_public_match_after_a_closing_decision_is_the_same_for_every_deal() {
    let mut seen = vec![];
    for answer in [[1u8; 32], [2; 32], [3; 32], [4; 32]] {
        let mut env = live();
        env.deal_hand(answer).expect("deal");
        env.close_preflop();
        seen.push((public_state(&env), env.last_cu));
    }
    assert!(seen.windows(2).all(|w| w[0] == w[1]), "{seen:?}");
}

#[test]
fn a_second_reveal_after_the_one_that_ended_the_match_is_refused_as_not_live() {
    // Two senders race for the same reveal (both pages, or a page and the keeper). The first
    // one shows the hand down and ends the Match; the other must read the table again.
    let mut env = ana_short_stacked(0);
    ben_shoves(&mut env);
    env.act(1, Action::Call).expect("call");
    env.next_slot();
    env.reveal().expect("the first reveal");
    let ended = bytes_of(&env.table());
    assert_eq!(env.table().game.status, holdem::STATUS_OVER);
    let (ana, ana_key) = env.person_of(1);
    let second = env.reveal_ix(ana_key);
    assert_eq!(
        custom_code(&env.send(&[second], &ana, &[]).unwrap_err()),
        dcode(E::NotLive)
    );
    env.next_slot();
    assert_eq!(custom_code(&env.reveal().unwrap_err()), dcode(E::NotLive));
    assert_eq!(bytes_of(&env.table()), ended, "the result stands untouched");
}

#[test]
fn a_second_reveal_after_one_that_opened_the_next_hand_finds_nothing_to_reveal() {
    let mut env = ana_short_stacked(1);
    ben_shoves(&mut env);
    env.act(1, Action::Call).expect("call");
    env.next_slot();
    env.reveal().expect("the first reveal");
    let after = bytes_of(&env.table());
    assert_eq!(env.table().game.hand_no, 2);
    let (ben, ben_key) = env.person_of(0);
    let second = env.reveal_ix(ben_key);
    assert_eq!(
        custom_code(&env.send(&[second], &ben, &[]).unwrap_err()),
        dcode(E::NothingToReveal)
    );
    assert_eq!(bytes_of(&env.table()), after);
}

#[test]
fn a_late_showdown_that_opens_another_hand_starts_a_full_shuffle_clock() {
    let mut env = ana_short_stacked(1);
    ben_shoves(&mut env);
    env.act(1, Action::Call).expect("call");
    // Nobody sends the reveal for ten minutes.
    env.later(600);
    env.reveal().expect("reveal");
    let g = env.table().game;
    assert_eq!(
        (g.status, g.hand_no, g.phase),
        (holdem::STATUS_LIVE, 2, SHUFFLE)
    );
    assert_eq!(
        g.deadline,
        env.now + holdem::ENTROPY_SECS,
        "the 60 seconds to shuffle start when the reveal lands"
    );
    assert_eq!((g.extensions, g.missed), (0, [0, 0]));
    env.later(holdem::ENTROPY_SECS);
    assert_eq!(
        custom_code(&env.claim_timeout().unwrap_err()),
        dcode(E::NotTimedOut)
    );
}

#[test]
fn a_match_voided_with_a_reveal_owed_leaves_nothing_owed_on_the_next_match() {
    let (mut env, _, _) = dealt();
    env.close_preflop();
    assert!(env.table().game.reveal_owed);
    let stuck = env.tmatch;
    env.set_time(T0 + holdem::TABLE_WINDOW_SECS + 1);
    core_refund(&mut env).expect("core refund");
    env.set_time(env.now + holdem::RELEASE_DELAY_SECS);
    env.begin_with(&[stuck]).expect("voids");
    assert_eq!(env.table().phase, holdem::TABLE_OVER);
    env.next_slot();
    assert_eq!(
        custom_code(&env.reveal().unwrap_err()),
        dcode(E::NotLive),
        "a voided Match shows no card"
    );
    assert_eq!(env.table().game.board, [NO_CARD; 5]);
    assert!(env.hole(0).is_blank() && env.hole(1).is_blank());

    env.open_and_join(ENTRY);
    env.assign(0, 0, 1).expect("assign epoch 1");
    env.set_time(env.now + holdem::RESET_DELAY_SECS);
    env.begin().expect("reset, then begin");
    let g = env.table().game;
    assert_eq!((g.reveal_owed, g.closed_slot), (false, 0));
    env.seat_players_standin();
    env.check_in(0).expect("check in 0");
    env.check_in(1).expect("check in 1");
    env.next_slot();
    assert_eq!(
        custom_code(&env.reveal().unwrap_err()),
        dcode(E::NothingToReveal)
    );
}

#[test]
fn a_timeout_claim_made_for_one_clock_never_lands_on_the_next_players() {
    // Ben's clock runs out. A claim for it is on its way when Ben acts after all; the claim
    // arrives when Ana's clock, which it was never made for, has run out as well.
    let (mut env, _, _) = dealt();
    let ben = usize::from(env.table().game.to_act);
    let bens_deadline = env.table().game.deadline;
    env.later(holdem::engine::TURN_SECS + 1);
    let stale = env.timeout_ix_for(a(env.oracle.pubkey()), bens_deadline);
    env.act(ben, Action::Raise { to: 200 })
        .expect("late, but nobody had claimed the clock");
    let g = env.table().game;
    assert_eq!(usize::from(g.to_act), 1 - ben);
    assert!(g.deadline > bens_deadline);
    env.later(holdem::engine::TURN_SECS + 5);
    assert!(
        env.now > env.table().game.deadline,
        "Ana's clock is over too"
    );
    assert_eq!(
        custom_code(&env.rollup(stale).unwrap_err()),
        dcode(E::ClockMoved)
    );
    assert_eq!(env.table().game, g, "nothing moved");
    assert_eq!(
        env.table().game.missed,
        [0, 0],
        "and nobody was charged a miss"
    );
    env.claim_timeout()
        .expect("a claim made for Ana's clock is taken");
    assert_eq!(env.table().game.missed[1 - ben], 1);
}

#[test]
fn a_timeout_claim_names_the_clock_it_saw_in_the_shuffle_too() {
    // The oracle is late and its wait starts a new clock: a second claim made for the first
    // shuffle clock does not spend another of the oracle's extensions.
    let mut env = live();
    let first = env.table().game.deadline;
    for seat in 0..2 {
        let secret = env.fresh_secret();
        env.contribute(seat, secret).expect("secret");
    }
    env.later(holdem::ENTROPY_SECS + 1);
    let stale = env.timeout_ix_for(a(env.oracle.pubkey()), first);
    env.claim_timeout()
        .expect("both are in: the wait is extended");
    let g = env.table().game;
    assert!(g.deadline > first && g.extensions == 1);
    env.later(holdem::ENTROPY_SECS + 1);
    assert_eq!(
        custom_code(&env.rollup(stale).unwrap_err()),
        dcode(E::ClockMoved)
    );
    assert_eq!(env.table().game.extensions, 1);
}
