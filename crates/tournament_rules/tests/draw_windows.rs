use tournament_rules::draw::{draw_window, DrawWindow, Provider};

fn w(index: u64, provider: Provider, end: i64) -> Option<DrawWindow> {
    Some(DrawWindow {
        index,
        provider,
        end,
    })
}

// Worked from the design (backup-vrf-design.md "Schedule"): 24 MagicBlock windows of 150 s,
// then ORAO 600 s and MagicBlock 150 s in turn.
#[test]
fn the_first_hour_is_24_magicblock_windows_of_150_seconds() {
    assert_eq!(draw_window(0, true), w(0, Provider::MagicBlock, 150));
    assert_eq!(draw_window(149, true), w(0, Provider::MagicBlock, 150));
    assert_eq!(draw_window(150, true), w(1, Provider::MagicBlock, 300));
    assert_eq!(draw_window(3_599, true), w(23, Provider::MagicBlock, 3_600));
}

#[test]
fn after_the_hour_orao_and_magicblock_take_turns() {
    assert_eq!(draw_window(3_600, true), w(24, Provider::Orao, 4_200));
    assert_eq!(draw_window(4_199, true), w(24, Provider::Orao, 4_200));
    assert_eq!(draw_window(4_200, true), w(25, Provider::MagicBlock, 4_350));
    assert_eq!(draw_window(4_350, true), w(26, Provider::Orao, 4_950));
    assert_eq!(draw_window(4_950, true), w(27, Provider::MagicBlock, 5_100));
}

#[test]
fn with_no_backup_magicblock_keeps_every_window() {
    assert_eq!(
        draw_window(3_600, false),
        w(24, Provider::MagicBlock, 3_750)
    );
    assert_eq!(
        draw_window(10_000, false),
        w(66, Provider::MagicBlock, 10_050)
    );
}

#[test]
fn there_is_no_window_before_the_draw_starts() {
    assert_eq!(draw_window(-1, true), None);
}
