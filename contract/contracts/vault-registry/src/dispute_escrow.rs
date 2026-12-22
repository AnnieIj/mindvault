//! Time-locked escrow holds for payments on a resource under dispute.
//!
//! When `open_dispute` moves a resource to `Disputed`, every payment that is
//! still `Escrowed` (unsettled) and recorded inside the refund window receives
//! a [`PaymentHold`]. While a hold is active:
//!
//! - `settle_payment` is rejected with `EscrowHeld`, so the creator's payout
//!   cannot be released;
//! - a buyer refund is accepted only after `resolve_dispute` has moved the
//!   resource to `Delisted` (buyer favour), via `record_creator_refund` or
//!   `record_admin_refund`.
//!
//! Resolution rules, applied by `resolve_dispute`:
//!
//! - `Listed` (creator favour): every hold on the resource is released with
//!   outcome `CreatorReleased`;
//! - `Delisted` (buyer favour): holds stay in place and become refundable;
//!   each refund releases its hold with outcome `BuyerRefunded`;
//! - `Frozen`: holds are left unchanged until they expire.
//!
//! A hold also expires on its own after [`DISPUTE_ESCROW_WINDOW_LEDGERS`]
//! ledgers. An expired hold is cleared the next time the payment is settled,
//! and that clearing emits `escrowrel` with outcome `TimedOut`.
//!
//! Only payments recorded after the registry began indexing per-resource
//! payments (`ResourcePayments`) can be held. Earlier receipts are not indexed.

use soroban_sdk::{contracttype, symbol_short, Env, String, Vec};

use crate::{
    AuxKey, DataKey, Error, PaymentReceipt, PaymentState, VaultRegistry, MAX_REFUND_WINDOW_LEDGERS,
};

/// How long a dispute hold lasts, in ledgers, counted from `open_dispute`.
pub const DISPUTE_ESCROW_WINDOW_LEDGERS: u32 = MAX_REFUND_WINDOW_LEDGERS;

/// A dispute hold on one payment receipt.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct PaymentHold {
    /// Resource whose dispute placed the hold.
    pub resource_id: String,
    /// Ledger sequence at which the hold expires. From this ledger on, the hold
    /// no longer blocks settlement.
    pub held_until: u32,
    /// `true` once `resolve_dispute` has resolved the dispute in the buyer's
    /// favour. Only then may a refund be recorded against the held payment.
    pub buyer_refund_enabled: bool,
}

/// Why a hold was released.
#[contracttype]
#[derive(Copy, Clone, Debug, PartialEq)]
pub enum EscrowOutcome {
    /// The dispute was resolved in the creator's favour, releasing the payout.
    CreatorReleased,
    /// The dispute was resolved in the buyer's favour and the buyer was refunded.
    BuyerRefunded,
    /// The hold passed `held_until` without a resolution and expired.
    TimedOut,
}

/// Payload of the `escrowhld` event.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct EscrowHeldEvent {
    pub payment_id: String,
    pub resource_id: String,
    pub held_until: u32,
}

/// Payload of the `escrowrel` event.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct EscrowReleasedEvent {
    pub payment_id: String,
    pub resource_id: String,
    pub outcome: EscrowOutcome,
}

/// Receipt ids recorded for `resource_id`, in recording order.
pub(crate) fn resource_payments(env: &Env, resource_id: &String) -> Vec<String> {
    env.storage()
        .persistent()
        .get(&AuxKey::ResourcePayments(resource_id.clone()))
        .unwrap_or_else(|| Vec::new(env))
}

/// Append a newly recorded receipt to its resource's payment index.
pub(crate) fn index_payment(env: &Env, resource_id: &String, receipt_id: &String) {
    let mut ids = resource_payments(env, resource_id);
    ids.push_back(receipt_id.clone());
    let key = AuxKey::ResourcePayments(resource_id.clone());
    env.storage().persistent().set(&key, &ids);
    VaultRegistry::bump_persistent(env, &key);
}

/// Place a hold on every still-`Escrowed` payment for `resource_id` that was
/// recorded within the refund window. Called by `open_dispute`.
pub(crate) fn open_holds(env: &Env, resource_id: &String) {
    let now = env.ledger().sequence();
    let window = VaultRegistry::refund_window(env.clone());
    let held_until = now.saturating_add(DISPUTE_ESCROW_WINDOW_LEDGERS);

    for receipt_id in resource_payments(env, resource_id).iter() {
        let receipt: PaymentReceipt = match env
            .storage()
            .persistent()
            .get(&DataKey::PaymentReceipt(receipt_id.clone()))
        {
            Some(receipt) => receipt,
            None => continue,
        };
        if receipt.state != PaymentState::Escrowed {
            continue;
        }
        if now >= receipt.recorded_at.saturating_add(window) {
            continue;
        }
        let key = AuxKey::PaymentHold(receipt_id.clone());
        if env.storage().persistent().has(&key) {
            continue;
        }
        let hold = PaymentHold {
            resource_id: resource_id.clone(),
            held_until,
            buyer_refund_enabled: false,
        };
        env.storage().persistent().set(&key, &hold);
        VaultRegistry::bump_persistent(env, &key);
        env.events().publish(
            (symbol_short!("escrowhld"), receipt_id.clone()),
            EscrowHeldEvent {
                payment_id: receipt_id,
                resource_id: resource_id.clone(),
                held_until,
            },
        );
    }
}

/// Release every hold on `resource_id` with `outcome`. Used when a dispute is
/// resolved in the creator's favour.
pub(crate) fn release_all(env: &Env, resource_id: &String, outcome: EscrowOutcome) {
    for receipt_id in resource_payments(env, resource_id).iter() {
        let key = AuxKey::PaymentHold(receipt_id.clone());
        let hold: PaymentHold = match env.storage().persistent().get(&key) {
            Some(hold) => hold,
            None => continue,
        };
        if hold.resource_id != *resource_id {
            continue;
        }
        env.storage().persistent().remove(&key);
        env.events().publish(
            (symbol_short!("escrowrel"), receipt_id.clone()),
            EscrowReleasedEvent {
                payment_id: receipt_id,
                resource_id: resource_id.clone(),
                outcome,
            },
        );
    }
}

/// Make every hold on `resource_id` refundable. Used when a dispute is
/// resolved in the buyer's favour.
pub(crate) fn enable_buyer_refunds(env: &Env, resource_id: &String) {
    for receipt_id in resource_payments(env, resource_id).iter() {
        let key = AuxKey::PaymentHold(receipt_id.clone());
        if let Some(mut hold) = env
            .storage()
            .persistent()
            .get::<AuxKey, PaymentHold>(&key)
        {
            if hold.resource_id == *resource_id {
                hold.buyer_refund_enabled = true;
                env.storage().persistent().set(&key, &hold);
                VaultRegistry::bump_persistent(env, &key);
            }
        }
    }
}

/// Whether a buyer refund may be recorded against the escrowed payment
/// `receipt_id` right now. This is a read-only check.
pub(crate) fn buyer_refund_allowed(env: &Env, receipt_id: &String) -> bool {
    match env
        .storage()
        .persistent()
        .get::<AuxKey, PaymentHold>(&AuxKey::PaymentHold(receipt_id.clone()))
    {
        Some(hold) => hold.buyer_refund_enabled && env.ledger().sequence() < hold.held_until,
        None => false,
    }
}

/// Clear the hold on `receipt_id` after a buyer refund was recorded for it.
pub(crate) fn release_after_refund(env: &Env, receipt_id: &String, resource_id: &String) {
    let key = AuxKey::PaymentHold(receipt_id.clone());
    if env.storage().persistent().has(&key) {
        env.storage().persistent().remove(&key);
        env.events().publish(
            (symbol_short!("escrowrel"), receipt_id.clone()),
            EscrowReleasedEvent {
                payment_id: receipt_id.clone(),
                resource_id: resource_id.clone(),
                outcome: EscrowOutcome::BuyerRefunded,
            },
        );
    }
}

/// Reject settlement while `receipt_id` is under an unexpired hold.
///
/// An expired hold is cleared here, and the clearing emits `escrowrel` with
/// outcome `TimedOut`. Returns `EscrowHeld` for an active hold.
pub(crate) fn require_no_active_hold(env: &Env, receipt_id: &String) -> Result<(), Error> {
    let key = AuxKey::PaymentHold(receipt_id.clone());
    let hold: PaymentHold = match env.storage().persistent().get(&key) {
        Some(hold) => hold,
        None => return Ok(()),
    };
    if env.ledger().sequence() < hold.held_until {
        return Err(Error::EscrowHeld);
    }
    env.storage().persistent().remove(&key);
    env.events().publish(
        (symbol_short!("escrowrel"), receipt_id.clone()),
        EscrowReleasedEvent {
            payment_id: receipt_id.clone(),
            resource_id: hold.resource_id,
            outcome: EscrowOutcome::TimedOut,
        },
    );
    Ok(())
}
