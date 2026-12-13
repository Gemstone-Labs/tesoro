//! Account sizes for the required deployment preflight (host tests only).
mod probe {
    #![allow(dead_code)]
    include!("../../../scripts/predeploy-probe.rs");
}
use crate::state::*;
use probe::fixed;

#[test]
fn emit_layouts() {
    println!("TESORO_PROGRAM {}", crate::ID);
    fixed::<Config>("Config", Config::SPACE);
    fixed::<InviteGate>("InviteGate", InviteGate::SPACE);
    fixed::<GameRecord>("GameRecord", GameRecord::SPACE);
    fixed::<PairState>("PairState", PairState::SPACE);
    fixed::<TesoroAccount>("TesoroAccount", TesoroAccount::SPACE);
    fixed::<MatchState>("MatchState", MatchState::SPACE);
    fixed::<SettlementReceipt>("SettlementReceipt", SettlementReceipt::SPACE);
    fixed::<Tournament>("Tournament", Tournament::SPACE);
    fixed::<TxpShard>("TxpShard", TxpShard::SPACE);
    fixed::<TxpRecord>("TxpRecord", TxpRecord::SPACE);
    fixed::<SponsorState>("SponsorState", SponsorState::SPACE);
    fixed::<ProtectionsState>("ProtectionsState", ProtectionsState::SPACE);
    fixed::<Profile>("Profile", Profile::SPACE);
    fixed::<ManySeatMatch>("ManySeatMatch", ManySeatMatch::SPACE);
    fixed::<SeatPage>("SeatPage", SeatPage::SPACE);
    fixed::<SeatMark>("SeatMark", SeatMark::SPACE);
    fixed::<KycClaim>("KycClaim", KycClaim::SPACE);
    probe::decode_report();
}
