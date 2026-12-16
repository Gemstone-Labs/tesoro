//! Account sizes for the required deployment preflight (host tests only).
mod probe {
    #![allow(dead_code)]
    include!("../../../scripts/predeploy-probe.rs");
}
use crate::state::*;
use anchor_lang::Space;
use probe::fixed;

#[test]
fn emit_layouts() {
    println!("TESORO_PROGRAM {}", crate::ID);
    fixed::<RailcarConfig>("RailcarConfig", 8 + RailcarConfig::INIT_SPACE);
    fixed::<Car>("Car", 8 + Car::INIT_SPACE);
    fixed::<Sponsor>("Sponsor", 8 + Sponsor::INIT_SPACE);
    fixed::<Fuel>("Fuel", 8 + Fuel::INIT_SPACE);
    fixed::<Vault>("Vault", 8 + Vault::INIT_SPACE);
    fixed::<BrakeSeat>("BrakeSeat", 8 + BrakeSeat::INIT_SPACE);
    fixed::<Table>("Table", Table::SPACE);
    probe::decode_report();
}
