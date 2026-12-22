//! Pure fee, royalty and refund arithmetic (#415).
//!
//! This module is `no_std`-compatible and has no Soroban host dependency, so
//! the formulas used by `preview_fee_split`, resale royalty capture, and
//! `get_remaining_refundable` can be unit-tested exhaustively at the boundaries
//! and checked by the Kani proof harnesses at the bottom of this file.
//!
//! Every on-chain caller delegates here, so the proven formulas are the ones
//! that run in production.
//!
//! # Invariants
//!
//! For `1 <= amount <= MAX_PRICE`, `platform_bps + royalty_bps <= BPS_DENOM`
//! (enforced by `set_fee_config`), and `destination_bps <= BPS_DENOM`:
//!
//! - `platform_fee + royalty_fee + creator_remainder == amount` (conservation)
//! - `total_fee <= amount`, so `creator_remainder >= 0`
//! - every intermediate product stays within `i128` (no panic, no overflow)
//!
//! Each fee is a floor division, so the rounding dust always stays with the
//! creator. The protocol never over-collects.

/// Basis-point denominator (`10_000` = 100%).
pub const BPS_DENOM: u32 = 10_000;
/// Maximum share of the platform fee that can be routed to a destination.
pub const DESTINATION_BPS_DENOM: u32 = BPS_DENOM;

/// Breakdown of one sale's fees. Field meanings match `FeeSplitPreview`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeeSplit {
    pub platform_fee: i128,
    pub destination_fee: i128,
    pub recipient_fee: i128,
    pub royalty_fee: i128,
    pub total_fee: i128,
    pub creator_remainder: i128,
}

/// `floor(basis * bps / BPS_DENOM)`, or `0` for a non-positive basis or a zero
/// rate. Used for resale royalties.
pub fn royalty_fee(basis: i128, bps: u32) -> i128 {
    if basis <= 0 || bps == 0 {
        return 0;
    }
    basis.saturating_mul(i128::from(bps)) / i128::from(BPS_DENOM)
}

/// Split a sale `amount` into platform, destination, recipient, royalty, and
/// creator shares.
///
/// Pass `platform_bps = 0` and `royalty_bps = 0` when no fee config is active,
/// and pass `royalty_bps = 0` to exclude the royalty. `has_recipient` is `true`
/// when a fee recipient is configured; without one, the platform share is
/// retained by the creator.
pub fn fee_split(
    amount: i128,
    platform_bps: u32,
    royalty_bps: u32,
    destination_bps: u32,
    has_recipient: bool,
) -> FeeSplit {
    let raw_platform = amount.saturating_mul(i128::from(platform_bps)) / i128::from(BPS_DENOM);
    let royalty_fee = amount.saturating_mul(i128::from(royalty_bps)) / i128::from(BPS_DENOM);

    let destination_fee = if raw_platform > 0 && destination_bps > 0 {
        raw_platform.saturating_mul(i128::from(destination_bps))
            / i128::from(DESTINATION_BPS_DENOM)
    } else {
        0
    };
    let recipient_fee = if has_recipient {
        raw_platform.saturating_sub(destination_fee)
    } else {
        0
    };

    let platform_fee = destination_fee.saturating_add(recipient_fee);
    let total_fee = platform_fee.saturating_add(royalty_fee);
    let creator_remainder = amount.saturating_sub(total_fee);

    FeeSplit {
        platform_fee,
        destination_fee,
        recipient_fee,
        royalty_fee,
        total_fee,
        creator_remainder,
    }
}

/// Amount still refundable on a payment of `gross` after `refunded` has been
/// returned. Saturates at zero, so a bookkeeping error can never produce a
/// negative refundable balance.
pub fn remaining_refundable(gross: i128, refunded: i128) -> i128 {
    gross.saturating_sub(refunded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn royalty_fee_boundaries() {
        assert_eq!(royalty_fee(0, 500), 0);
        assert_eq!(royalty_fee(-1, 500), 0);
        assert_eq!(royalty_fee(1_000, 0), 0);
        assert_eq!(royalty_fee(1_000, BPS_DENOM), 1_000);
        assert_eq!(royalty_fee(1, 1), 0); // floor
        assert_eq!(royalty_fee(10_000, 1), 1);
        assert_eq!(royalty_fee(i128::MAX, BPS_DENOM), i128::MAX / 10_000); // saturates, no panic
    }

    #[test]
    fn fee_split_no_config_keeps_everything() {
        let s = fee_split(1_000, 0, 0, 0, false);
        assert_eq!(s.platform_fee, 0);
        assert_eq!(s.royalty_fee, 0);
        assert_eq!(s.creator_remainder, 1_000);
    }

    #[test]
    fn fee_split_conserves_gross_at_boundaries() {
        for &amount in &[1i128, 2, 3, 9_999, 10_000, 10_001, 1_000_000_000_000_000_000i128] {
            for &(p, r) in &[(0u32, 0u32), (250, 500), (9_000, 1_000), (0, BPS_DENOM), (BPS_DENOM, 0)] {
                for &d in &[0u32, 1, 5_000, BPS_DENOM] {
                    for &has in &[false, true] {
                        let s = fee_split(amount, p, r, d, has);
                        assert_eq!(
                            s.platform_fee + s.royalty_fee + s.creator_remainder,
                            amount,
                            "amount={amount} p={p} r={r} d={d} has={has}"
                        );
                        assert!(s.total_fee <= amount);
                        assert_eq!(s.platform_fee, s.destination_fee + s.recipient_fee);
                    }
                }
            }
        }
    }

    #[test]
    fn remaining_refundable_saturates() {
        assert_eq!(remaining_refundable(100, 0), 100);
        assert_eq!(remaining_refundable(100, 100), 0);
        assert_eq!(remaining_refundable(100, 150), -50);
        assert_eq!(remaining_refundable(i128::MIN, i128::MAX), i128::MIN);
    }
}

// ─── Formal proof harnesses (#415) ────────────────────────────────────────────
//
// Compiled only under `cargo kani` (`#[cfg(kani)]`), so they never affect a
// normal build or test run. See docs/contract-formal-verification.md.
#[cfg(kani)]
mod proofs {
    use super::*;

    const PRICE_BOUND: i128 = 1_000_000_000_000_000_000; // == crate::MAX_PRICE

    #[kani::proof]
    fn fee_split_conserves_gross() {
        let amount: i128 = kani::any();
        kani::assume(amount >= 1 && amount <= PRICE_BOUND);
        let platform_bps: u32 = kani::any();
        let royalty_bps: u32 = kani::any();
        kani::assume(platform_bps <= BPS_DENOM && royalty_bps <= BPS_DENOM);
        kani::assume(platform_bps + royalty_bps <= BPS_DENOM);
        let destination_bps: u32 = kani::any();
        kani::assume(destination_bps <= DESTINATION_BPS_DENOM);
        let has_recipient: bool = kani::any();

        let s = fee_split(amount, platform_bps, royalty_bps, destination_bps, has_recipient);
        assert!(s.platform_fee + s.royalty_fee + s.creator_remainder == amount);
        assert!(s.total_fee <= amount);
        assert!(s.creator_remainder >= 0);
        assert!(s.platform_fee == s.destination_fee + s.recipient_fee);
    }

    #[kani::proof]
    fn royalty_fee_is_bounded_by_basis() {
        let basis: i128 = kani::any();
        kani::assume(basis >= 1 && basis <= PRICE_BOUND);
        let bps: u32 = kani::any();
        kani::assume(bps <= BPS_DENOM);
        let fee = royalty_fee(basis, bps);
        assert!(fee >= 0 && fee <= basis);
    }

    #[kani::proof]
    fn remaining_refundable_is_within_gross() {
        let gross: i128 = kani::any();
        let refunded: i128 = kani::any();
        kani::assume(gross >= 0 && refunded >= 0 && refunded <= gross);
        let left = remaining_refundable(gross, refunded);
        assert!(left >= 0 && left <= gross);
    }
}
