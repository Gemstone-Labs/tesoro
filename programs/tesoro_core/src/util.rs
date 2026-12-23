use crate::error::{core_err, TesoroError};
use crate::state::*;
use anchor_lang::prelude::*;

pub fn now() -> Result<i64> {
    Ok(Clock::get()?.unix_timestamp)
}

/// Whether `signer` may act for the Player `account` on a Match side that names `named` as its
/// seat key: the Account's own wallet (the key its address derives from), or that seat key. A
/// wallet that wanted no seat key names itself.
pub fn acts_for(account: &Pubkey, signer: &Pubkey, named: &Pubkey) -> bool {
    signer == named || account_pda(signer) == *account
}

/// The Protections at a Player Account's Protections address (checked by the caller's seeds).
/// Nothing lives there until the Player sets a Protection: `None`.
fn read_protections(protections: &AccountInfo) -> Result<Option<crate::ledger::Protections>> {
    if protections.owner != &crate::ID || protections.data_is_empty() {
        return Ok(None);
    }
    let data = protections.try_borrow_data()?;
    Ok(Some(
        ProtectionsState::try_deserialize(&mut &data[..])?.inner,
    ))
}

/// Whether the Account whose Protections these are is on a Break or Self-Excluded right now.
/// `protections` must be the Account's Protections address (the caller checks it); nothing there
/// means no Protection was ever set.
pub fn is_away(protections: &AccountInfo) -> Result<bool> {
    let ts = now()?;
    Ok(read_protections(protections)?.is_some_and(|p| p.away(ts)))
}

/// Refuses while the Account is on a Break or Self-Excluded (Gema purchases).
pub fn require_can_play(protections: &AccountInfo) -> Result<()> {
    match read_protections(protections)? {
        Some(p) => p.check_play(now()?).map_err(core_err),
        None => Ok(()),
    }
}

/// Counts `gemas` the Player puts into a Match: refused during a Break or Self-Exclusion, else
/// against the Entry Limit. Returns the start of the period the entry counted in (zero: nothing
/// counted), so a refund can give it back.
pub fn count_entry(protections: &AccountInfo, gemas: u64) -> Result<i64> {
    if protections.owner != &crate::ID || protections.data_is_empty() {
        return Ok(0);
    }
    require!(protections.is_writable, TesoroError::NotWritable);
    let mut data = protections.try_borrow_mut_data()?;
    let mut p = ProtectionsState::try_deserialize(&mut &data[..])?;
    let ts = now()?;
    p.inner.check_play(ts).map_err(core_err)?;
    let period = p
        .inner
        .entry_limit
        .count_entry(ts, gemas)
        .map_err(core_err)?;
    p.try_serialize(&mut &mut data[..])?;
    Ok(period.unwrap_or(0))
}

/// Gives back `gemas` counted in the period starting at `period_start` to `account`'s Protections,
/// found among `infos` at its address. A count was stored, so the Protections exist: leaving them
/// out is refused.
pub fn release_entry(
    infos: &[AccountInfo],
    account: &Pubkey,
    gemas: u64,
    period_start: i64,
) -> Result<()> {
    if period_start == 0 {
        return Ok(());
    }
    let at = protections_pda(account);
    let info = infos
        .iter()
        .find(|i| i.key == &at)
        .ok_or(TesoroError::MissingAccount)?;
    require_keys_eq!(*info.owner, crate::ID, TesoroError::InvalidAccount);
    require!(info.is_writable, TesoroError::NotWritable);
    let mut data = info.try_borrow_mut_data()?;
    let mut p = ProtectionsState::try_deserialize(&mut &data[..])?;
    p.inner
        .entry_limit
        .release_entry(now()?, gemas, period_start);
    p.try_serialize(&mut &mut data[..])?;
    Ok(())
}

/// Moves lamports out of an account this program owns.
pub fn move_lamports(from: &AccountInfo, to: &AccountInfo, amount: u64) -> Result<()> {
    **from.try_borrow_mut_lamports()? = from
        .lamports()
        .checked_sub(amount)
        .ok_or(ProgramError::InsufficientFunds)?;
    **to.try_borrow_mut_lamports()? = to
        .lamports()
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    Ok(())
}
