//! Fee split preview calculation for proposed sale amounts (`preview_fee_split`).

use soroban_sdk::{contracttype, Env};

use crate::{math, DataKey, Error, FeeConfig, FeeDestinationConfig, MAX_PRICE};

/// `amount * bps / FEE_BPS_DENOM` (floor). Overflow of the intermediate product
/// is reported as a typed error instead of saturating silently.
pub(crate) fn bps_of(amount: i128, bps: u32) -> Result<i128, Error> {
    amount
        .checked_mul(i128::from(bps))
        .ok_or(Error::PriceExceedsMax)
        .map(|product| product / i128::from(FEE_BPS_DENOM))
}

/// Exact integer fee and creator remainder calculation for a price before
/// payment recording.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct FeeSplitPreview {
    /// Proposed sale amount or price in USDC stroops.
    pub amount: i128,
    /// Total platform fee in USDC stroops (destination_fee + recipient_fee).
    pub platform_fee: i128,
    /// Portion of the platform fee routed to destination (Burn or Charity).
    pub destination_fee: i128,
    /// Portion of the platform fee routed to the platform fee_recipient.
    pub recipient_fee: i128,
    /// Creator royalty fee in USDC stroops.
    pub royalty_fee: i128,
    /// Sum of all fee deductions in USDC stroops (platform_fee + royalty_fee).
    pub total_fee: i128,
    /// Net remainder payable to the creator in USDC stroops (amount - total_fee).
    pub creator_remainder: i128,
}

/// Calculate the exact integer fee split for a proposed sale amount according to
/// the active registry FeeConfig and FeeDestination.
pub(crate) fn compute(env: &Env, amount: i128) -> Result<FeeSplitPreview, Error> {
    compute_with_royalty(env, amount, true)
}

/// Calculate a fee split, optionally suppressing the configured royalty.
pub(crate) fn compute_with_royalty(
    env: &Env,
    amount: i128,
    include_royalty: bool,
) -> Result<FeeSplitPreview, Error> {
    compute_for_creator(env, amount, include_royalty, None)
}

/// Calculate a fee split with an explicit platform fee rate.
///
/// `platform_bps_override` replaces the configured `FeeConfig.platform_fee_bps`
/// for this calculation. It is used for the creator's volume-tier rate (see
/// `fee_tiers`). `None` keeps the configured base rate.
pub(crate) fn compute_for_creator(
    env: &Env,
    amount: i128,
    include_royalty: bool,
    platform_bps_override: Option<u32>,
) -> Result<FeeSplitPreview, Error> {
    if amount <= 0 {
        return Err(Error::InvalidPrice);
    }
    if amount > MAX_PRICE {
        return Err(Error::PriceExceedsMax);
    }

    let fee_config = env
        .storage()
        .instance()
        .get::<DataKey, FeeConfig>(&DataKey::FeeConfig);
    let dest_config: FeeDestinationConfig = env
        .storage()
        .instance()
        .get(&DataKey::FeeDestination)
        .unwrap_or(FeeDestinationConfig {
            bps: 0,
            destination: crate::FeeDestination::None,
        });

    let (raw_platform_fee, royalty_fee) = match fee_config {
        Some(ref config) => {
            let platform_bps = platform_bps_override.unwrap_or(config.platform_fee_bps);
            let pf = amount.saturating_mul(i128::from(platform_bps)) / i128::from(FEE_BPS_DENOM);
            let pf = bps_of(amount, config.platform_fee_bps)?;
            let rf = if include_royalty {
                bps_of(amount, config.royalty_bps)?
            } else {
                0
            };
            (pf, rf)
        }
        None => (0i128, 0i128),
    };

    let destination_fee = if raw_platform_fee > 0 && dest_config.bps > 0 {
        raw_platform_fee
            .checked_mul(i128::from(dest_config.bps))
            .ok_or(Error::TotalFeeTooHigh)?
            / i128::from(MAX_FEE_DESTINATION_BPS)
    } else {
        0i128
    };

    let recipient_fee = if let Some(ref config) = fee_config {
        if config.fee_recipient.is_some() {
            raw_platform_fee
                .checked_sub(destination_fee)
                .ok_or(Error::TotalFeeTooHigh)?
        } else {
            0i128
        }
    } else {
        0i128
    };

    let platform_fee = destination_fee
        .checked_add(recipient_fee)
        .ok_or(Error::TotalFeeTooHigh)?;
    let total_fee = platform_fee
        .checked_add(royalty_fee)
        .ok_or(Error::TotalFeeTooHigh)?;
    let creator_remainder = amount
        .checked_sub(total_fee)
        .ok_or(Error::TotalFeeTooHigh)?;
    // No fee config means zero platform and royalty rates, which the shared
    // formula turns into an all-zero split with the full amount to the creator.
    let (platform_bps, royalty_bps, has_recipient) = match fee_config {
        Some(ref config) => (
            config.platform_fee_bps,
            if include_royalty { config.royalty_bps } else { 0 },
            config.fee_recipient.is_some(),
        ),
        None => (0, 0, false),
    };
    let split = math::fee_split(
        amount,
        platform_bps,
        royalty_bps,
        dest_config.bps,
        has_recipient,
    );

    Ok(FeeSplitPreview {
        amount,
        platform_fee: split.platform_fee,
        destination_fee: split.destination_fee,
        recipient_fee: split.recipient_fee,
        royalty_fee: split.royalty_fee,
        total_fee: split.total_fee,
        creator_remainder: split.creator_remainder,
    })
}

/// Estimate cumulative creator net earnings and royalty payouts across `sales_count` sales.
pub(crate) fn estimate_creator_earnings(
    env: &Env,
    unit_price: i128,
    sales_count: u32,
) -> Result<i128, Error> {
    let preview = compute(env, unit_price)?;
    let per_sale_creator_total = preview
        .creator_remainder
        .checked_add(preview.royalty_fee)
        .ok_or(Error::PriceExceedsMax)?;
    per_sale_creator_total
        .checked_mul(i128::from(sales_count))
        .ok_or(Error::PriceExceedsMax)
}
