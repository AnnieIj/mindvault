//! Volume-tiered platform fee schedule (`set_fee_tiers`).
//!
//! The admin may configure up to [`MAX_FEE_TIERS`] tiers. Each tier maps a
//! creator's lifetime settled volume (`min_volume`, USDC base units) to a
//! platform fee in basis points. Tiers are strictly ascending by `min_volume`,
//! and `fee_bps` is non-increasing, so higher volume never pays more.
//!
//! A creator's effective rate is the `fee_bps` of the highest tier whose
//! `min_volume` the creator has reached. Below the first tier, or with no tiers
//! configured, the base `FeeConfig.platform_fee_bps` applies. A tier can never
//! raise the base rate: the effective rate is capped at the current base.
//!
//! Each payment snapshots its full fee split when it is recorded
//! (`PaymentFeeSplit`), so a later tier or fee change does not alter the fee on
//! an in-flight payment.

use soroban_sdk::{contracttype, Address, Env, Vec};

use crate::{AuxKey, DataKey, Error, FeeConfig, MAX_FEE_BPS};

/// Maximum number of volume tiers the admin may configure.
pub const MAX_FEE_TIERS: u32 = 5;

/// One rung of the fee schedule.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct FeeTier {
    /// Lifetime settled volume, in USDC base units, at which this tier starts.
    pub min_volume: i128,
    /// Platform fee in basis points for creators at or above `min_volume`.
    pub fee_bps: u32,
}

/// The configured tier table, ascending by `min_volume`. Empty when no custom
/// tiers are set.
pub(crate) fn tiers(env: &Env) -> Vec<FeeTier> {
    env.storage()
        .instance()
        .get(&AuxKey::FeeTiers)
        .unwrap_or_else(|| Vec::new(env))
}

/// Validate a proposed tier table against the base platform fee.
///
/// Rejects the table with `InvalidFeeTiers` when it has more than
/// [`MAX_FEE_TIERS`] entries, a negative `min_volume`, thresholds that are not
/// strictly ascending (which also rules out duplicate minimums), a `fee_bps`
/// that increases between tiers, or a `fee_bps` above `MAX_FEE_BPS` or above
/// `base_bps`. An empty table is valid and clears the schedule.
pub(crate) fn validate(tiers: &Vec<FeeTier>, base_bps: u32) -> Result<(), Error> {
    if tiers.len() > MAX_FEE_TIERS {
        return Err(Error::InvalidFeeTiers);
    }
    let mut previous: Option<FeeTier> = None;
    for tier in tiers.iter() {
        if tier.min_volume < 0 || tier.fee_bps > MAX_FEE_BPS || tier.fee_bps > base_bps {
            return Err(Error::InvalidFeeTiers);
        }
        if let Some(ref prev) = previous {
            if tier.min_volume <= prev.min_volume || tier.fee_bps > prev.fee_bps {
                return Err(Error::InvalidFeeTiers);
            }
        }
        previous = Some(tier);
    }
    Ok(())
}

/// Lifetime settled volume for `creator`, in USDC base units.
pub(crate) fn settled_volume(env: &Env, creator: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&AuxKey::SettledVolume(creator.clone()))
        .unwrap_or(0)
}

/// Add `amount` to `creator`'s settled volume. Called when a payment settles.
pub(crate) fn add_settled_volume(env: &Env, creator: &Address, amount: i128) {
    let key = AuxKey::SettledVolume(creator.clone());
    let next = settled_volume(env, creator).saturating_add(amount);
    env.storage().persistent().set(&key, &next);
    crate::VaultRegistry::bump_persistent(env, &key);
}

/// Platform fee rate, in basis points, that applies to `creator`'s next sale.
pub(crate) fn effective_platform_bps(env: &Env, creator: &Address) -> u32 {
    let base = env
        .storage()
        .instance()
        .get::<DataKey, FeeConfig>(&DataKey::FeeConfig)
        .map(|config| config.platform_fee_bps)
        .unwrap_or(0);
    let table = tiers(env);
    if table.is_empty() {
        return base;
    }
    let volume = settled_volume(env, creator);
    let mut bps = base;
    // Tiers are ascending, so the last tier the creator has reached wins.
    for tier in table.iter() {
        if volume < tier.min_volume {
            break;
        }
        bps = tier.fee_bps.min(base);
    }
    bps
}
