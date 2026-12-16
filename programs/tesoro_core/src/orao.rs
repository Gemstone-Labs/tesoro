//! ORAO VRF classic, the draw's backup randomness (ticket 08, `backup-vrf-design.md`). Its program
//! is closed source and its crate is stubs, so the one instruction we send and the two accounts we
//! read are written out here and checked against ORAO's own types in this module's tests.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};

/// ORAO VRF classic: the same id on devnet and mainnet.
pub const PROGRAM_ID: Pubkey = pubkey!("VRFzZoJdhFWL8rkvu87LpKM3RbcVezpMEc6X5GVDr7y");
/// Its network state, `["orao-vrf-network-configuration"]`: fee, treasury, signers.
pub const NETWORK_STATE: Pubkey = pubkey!("5ER1oENnV4srxYdAynUfRzWeQCPQaqMiAp4VqyMbSqnK");
/// Seed of a request account, `["orao-vrf-randomness-request", seed]`.
pub const REQUEST_SEED: &[u8] = b"orao-vrf-randomness-request";

/// Anchor discriminator of `request_v2` (`sha256("global:request_v2")[..8]`).
const REQUEST_V2: [u8; 8] = [38, 151, 209, 6, 195, 102, 28, 217];
/// Anchor discriminator of the `RandomnessV2` account.
const RANDOMNESS_V2: [u8; 8] = [139, 239, 184, 215, 227, 86, 191, 226];
/// Anchor discriminator of the `NetworkState` account.
const NETWORK_STATE_DISC: [u8; 8] = [212, 237, 148, 56, 97, 245, 51, 169];
/// A fulfilled `RandomnessV2`: discriminator, tag 1, client, seed, the 64-byte answer.
const TAG_AT: usize = 8;
const SEED_AT: usize = TAG_AT + 1 + 32;
const ANSWER_AT: usize = SEED_AT + 32;
const FULFILLED_LEN: usize = ANSWER_AT + 64;
const FULFILLED: u8 = 1;
/// `NetworkState`: discriminator, then `config.authority`, then `config.treasury`.
const TREASURY_AT: usize = 8 + 32;

/// ORAO's request account for `seed`.
pub fn request_address(seed: &[u8; 32]) -> Pubkey {
    Pubkey::find_program_address(&[REQUEST_SEED, seed], &PROGRAM_ID).0
}

/// `request_v2(seed)`: `payer` pays ORAO's fee to `treasury` and the request account's rent.
pub fn request_v2(payer: Pubkey, treasury: Pubkey, request: Pubkey, seed: [u8; 32]) -> Instruction {
    let mut data = REQUEST_V2.to_vec();
    data.extend_from_slice(&seed);
    Instruction {
        program_id: PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(payer, true),
            AccountMeta::new(NETWORK_STATE, false),
            AccountMeta::new(treasury, false),
            AccountMeta::new(request, false),
            AccountMeta::new_readonly(anchor_lang::system_program::ID, false),
        ],
        data,
    }
}

/// The SOL treasury named in ORAO's network state, if the account is ORAO's network state.
pub fn treasury(info: &AccountInfo) -> Option<Pubkey> {
    if info.key != &NETWORK_STATE || info.owner != &PROGRAM_ID {
        return None;
    }
    let data = info.try_borrow_data().ok()?;
    if data.get(..8)? != NETWORK_STATE_DISC {
        return None;
    }
    Pubkey::try_from(data.get(TREASURY_AT..TREASURY_AT + 32)?).ok()
}

/// ORAO's 64-byte answer for `seed`, if `info` holds one: owned by ORAO, a fulfilled
/// `RandomnessV2` of exactly that layout, for exactly this seed. Anything else (no account, a
/// pending request, the legacy layout, a layout ORAO adds later) is no answer. The caller checks
/// the address.
pub fn answer(info: &AccountInfo, seed: &[u8; 32]) -> Option<[u8; 64]> {
    if info.owner != &PROGRAM_ID {
        return None;
    }
    let data = info.try_borrow_data().ok()?;
    fulfilled(&data, seed)
}

fn fulfilled(data: &[u8], seed: &[u8; 32]) -> Option<[u8; 64]> {
    if data.len() != FULFILLED_LEN
        || data.get(..TAG_AT)? != RANDOMNESS_V2
        || *data.get(TAG_AT)? != FULFILLED
        || data.get(SEED_AT..ANSWER_AT)? != seed.as_slice()
    {
        return None;
    }
    data.get(ANSWER_AT..FULFILLED_LEN)?.try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::{AccountSerialize, Discriminator, InstructionData, ToAccountMetas};
    use orao_solana_vrf::state::{
        FulfilledRequest, NetworkConfiguration, NetworkState, PendingRequest, RandomnessV2,
        RequestAccount,
    };

    const SEED: [u8; 32] = [7; 32];

    fn serialized<T: AccountSerialize>(value: &T) -> Vec<u8> {
        let mut out = vec![];
        value.try_serialize(&mut out).unwrap();
        out
    }

    #[test]
    fn the_addresses_and_discriminators_are_oraos() {
        assert_eq!(PROGRAM_ID, orao_solana_vrf::id());
        assert_eq!(
            NETWORK_STATE,
            orao_solana_vrf::network_state_account_address(&orao_solana_vrf::id())
        );
        assert_eq!(
            request_address(&SEED),
            orao_solana_vrf::randomness_account_address(&orao_solana_vrf::id(), &SEED)
        );
        assert_eq!(RandomnessV2::DISCRIMINATOR, RANDOMNESS_V2);
        assert_eq!(NetworkState::DISCRIMINATOR, NETWORK_STATE_DISC);
    }

    #[test]
    fn the_request_matches_oraos_request_v2() {
        let (payer, treasury) = (Pubkey::new_unique(), Pubkey::new_unique());
        let request = request_address(&SEED);
        let ours = request_v2(payer, treasury, request, SEED);
        let theirs = orao_solana_vrf::accounts::RequestV2 {
            payer,
            network_state: NETWORK_STATE,
            treasury,
            request,
            system_program: anchor_lang::system_program::ID,
        }
        .to_account_metas(None);
        assert_eq!(
            ours.data,
            orao_solana_vrf::instruction::RequestV2 { seed: SEED }.data()
        );
        assert_eq!(ours.accounts.len(), theirs.len());
        for (a, b) in ours.accounts.iter().zip(&theirs) {
            assert_eq!(
                (a.pubkey, a.is_signer, a.is_writable),
                (b.pubkey, b.is_signer, b.is_writable)
            );
        }
    }

    #[test]
    fn a_fulfilled_request_for_the_seed_is_an_answer_and_nothing_else_is() {
        let answer_bytes = [9u8; 64];
        let fulfilled_account = RandomnessV2 {
            request: RequestAccount::Fulfilled(FulfilledRequest {
                client: Pubkey::new_unique(),
                seed: SEED,
                randomness: answer_bytes,
            }),
        };
        let data = serialized(&fulfilled_account);
        assert_eq!(data.len(), FULFILLED_LEN);
        assert_eq!(fulfilled(&data, &SEED), Some(answer_bytes));
        assert_eq!(fulfilled(&data, &[8; 32]), None);

        let pending = RandomnessV2 {
            request: RequestAccount::Pending(PendingRequest {
                client: Pubkey::new_unique(),
                seed: SEED,
                responses: vec![],
            }),
        };
        assert_eq!(fulfilled(&serialized(&pending), &SEED), None);
        let mut longer = data.clone();
        longer.push(0);
        assert_eq!(fulfilled(&longer, &SEED), None);
        let mut other_kind = data;
        other_kind[0] ^= 1;
        assert_eq!(fulfilled(&other_kind, &SEED), None);
    }

    #[test]
    fn the_treasury_is_read_from_the_network_state() {
        let t = Pubkey::new_unique();
        let state = NetworkState {
            config: NetworkConfiguration {
                authority: Pubkey::new_unique(),
                treasury: t,
                request_fee: 500_000,
                fulfillment_authorities: vec![Pubkey::new_unique()],
                token_fee_config: None,
            },
            num_received: 3,
        };
        let mut data = serialized(&state);
        let mut lamports = 0;
        let info = AccountInfo::new(
            &NETWORK_STATE,
            false,
            false,
            &mut lamports,
            &mut data,
            &PROGRAM_ID,
            false,
            0,
        );
        assert_eq!(treasury(&info), Some(t));
    }
}
