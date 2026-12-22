//! Creator-curated resource bundles with one atomic settlement (#403).
//!
//! A creator bundles up to [`MAX_BUNDLE_ITEMS`] of their own listed resources
//! under a single price. `record_bundle_payment` anchors one receipt covering
//! every member and splits the fee once on the bundle total.
//!
//! Stale purchases are prevented at the point of sale: a bundle is purchasable
//! only while every member is still `Listed` and still owned by the bundle's
//! creator. A member that is tombstoned, frozen, disputed, delisted, or
//! transferred therefore makes the bundle unpurchasable, with no hook needed in
//! the functions that change those members. `is_bundle_purchasable` exposes the
//! same check to clients.

use soroban_sdk::{contracttype, symbol_short, Address, Env, String, Vec};

use crate::{
    fee_split_preview::{self, FeeSplitPreview},
    fee_tiers, AuxKey, DataKey, Error, ResourceState, VaultRegistry,
};

/// Maximum number of resources in one bundle.
pub const MAX_BUNDLE_ITEMS: u32 = 10;

/// A creator's bundle of resources sold at one price.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Bundle {
    pub bundle_id: u64,
    /// Owner of every member resource at creation. Must still own them to sell.
    pub creator: Address,
    /// Member resource ids. Unique, and between 1 and `MAX_BUNDLE_ITEMS`.
    pub resource_ids: Vec<String>,
    /// Bundle price in USDC base units.
    pub price: i128,
    /// `false` after `delist_bundle`. Delisted bundles cannot be purchased.
    pub listed: bool,
    pub created_at: u32,
    pub updated_at: u32,
}

/// One atomic settlement covering every member of a bundle.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct BundlePayment {
    pub receipt_id: String,
    pub bundle_id: u64,
    pub payer: Address,
    pub creator: Address,
    /// Snapshot of the bundle's member ids at purchase time.
    pub resource_ids: Vec<String>,
    pub amount: i128,
    pub tx_hash: String,
    /// Fee split on the bundle total, at the creator's tier at purchase time.
    pub split: FeeSplitPreview,
    pub recorded_at: u32,
}

fn load(env: &Env, bundle_id: u64) -> Result<Bundle, Error> {
    env.storage()
        .persistent()
        .get(&AuxKey::Bundle(bundle_id))
        .ok_or(Error::NotFound)
}

fn store(env: &Env, bundle: &Bundle) {
    let key = AuxKey::Bundle(bundle.bundle_id);
    env.storage().persistent().set(&key, bundle);
    VaultRegistry::bump_persistent(env, &key);
}

fn require_owner(bundle: &Bundle, creator: &Address) -> Result<(), Error> {
    if bundle.creator != *creator {
        return Err(Error::Unauthorized);
    }
    Ok(())
}

/// Create a bundle and return its id. Ids start at 1.
pub(crate) fn create(
    env: &Env,
    creator: &Address,
    resource_ids: Vec<String>,
    price: i128,
) -> Result<u64, Error> {
    let n = resource_ids.len();
    if n == 0 || n > MAX_BUNDLE_ITEMS {
        return Err(Error::InvalidBundle);
    }
    VaultRegistry::validate_price(env, price)?;

    for i in 0..n {
        let id = resource_ids.get(i).ok_or(Error::InvalidBundle)?;
        VaultRegistry::validate_resource_id(&id)?;
        for j in (i + 1)..n {
            if resource_ids.get(j) == Some(id.clone()) {
                return Err(Error::InvalidBundle);
            }
        }
        // Members must be the creator's own resources and currently for sale.
        let resource = VaultRegistry::load(env, &id)?;
        if resource.creator != *creator {
            return Err(Error::Unauthorized);
        }
        if resource.state != ResourceState::Listed {
            return Err(Error::InvalidBundle);
        }
    }

    let count: u64 = env
        .storage()
        .instance()
        .get(&AuxKey::BundleCount)
        .unwrap_or(0);
    let bundle_id = count.checked_add(1).ok_or(Error::CountOverflow)?;
    env.storage()
        .instance()
        .set(&AuxKey::BundleCount, &bundle_id);
    VaultRegistry::bump_instance(env);

    let now = env.ledger().sequence();
    let bundle = Bundle {
        bundle_id,
        creator: creator.clone(),
        resource_ids,
        price,
        listed: true,
        created_at: now,
        updated_at: now,
    };
    store(env, &bundle);
    env.events()
        .publish((symbol_short!("bundlecr"), bundle_id), bundle);
    Ok(bundle_id)
}

/// Change a bundle's price. Only its creator may do this.
pub(crate) fn update_price(
    env: &Env,
    creator: &Address,
    bundle_id: u64,
    price: i128,
) -> Result<(), Error> {
    let mut bundle = load(env, bundle_id)?;
    require_owner(&bundle, creator)?;
    VaultRegistry::validate_price(env, price)?;
    bundle.price = price;
    bundle.updated_at = env.ledger().sequence();
    store(env, &bundle);
    env.events()
        .publish((symbol_short!("bundleupd"), bundle_id), bundle);
    Ok(())
}

/// Take a bundle off sale. Only its creator may do this.
pub(crate) fn delist(env: &Env, creator: &Address, bundle_id: u64) -> Result<(), Error> {
    let mut bundle = load(env, bundle_id)?;
    require_owner(&bundle, creator)?;
    bundle.listed = false;
    bundle.updated_at = env.ledger().sequence();
    store(env, &bundle);
    env.events()
        .publish((symbol_short!("bundledl"), bundle_id), bundle);
    Ok(())
}

pub(crate) fn get(env: &Env, bundle_id: u64) -> Result<Bundle, Error> {
    load(env, bundle_id)
}

/// Whether `bundle` can be sold right now. True only if the bundle is listed
/// and every member is still `Listed` and still owned by the bundle's creator.
pub(crate) fn is_purchasable(env: &Env, bundle: &Bundle) -> bool {
    if !bundle.listed {
        return false;
    }
    for id in bundle.resource_ids.iter() {
        let ok = match VaultRegistry::load(env, &id) {
            Ok(resource) => {
                resource.creator == bundle.creator && resource.state == ResourceState::Listed
            }
            Err(_) => false,
        };
        if !ok {
            return false;
        }
    }
    true
}

/// Record one atomic settlement for `bundle_id`. The caller has already
/// checked auth, the settler role, pause state, and the argument formats.
///
/// Rejects the purchase with `BundleNotPurchasable` if any check in
/// [`is_purchasable`] fails, and with `PaymentAmountMismatch` unless `amount`
/// equals the bundle price. The receipt id and tx hash must be unused; a
/// reused one fails with `ReceiptAlreadyExists` or `DuplicateTxHash`. The bundle
/// is settled immediately, so its total counts toward the creator's settled
/// volume.
pub(crate) fn record_payment(
    env: &Env,
    receipt_id: String,
    bundle_id: u64,
    payer: Address,
    amount: i128,
    tx_hash: String,
) -> Result<BundlePayment, Error> {
    let bundle = load(env, bundle_id)?;
    if !is_purchasable(env, &bundle) {
        return Err(Error::BundleNotPurchasable);
    }
    if amount != bundle.price {
        return Err(Error::PaymentAmountMismatch);
    }
    if env
        .storage()
        .persistent()
        .has(&DataKey::PaymentReceipt(receipt_id.clone()))
        || env
            .storage()
            .persistent()
            .has(&AuxKey::BundlePayment(receipt_id.clone()))
    {
        return Err(Error::ReceiptAlreadyExists);
    }
    if env
        .storage()
        .persistent()
        .has(&DataKey::PaymentTxHash(tx_hash.clone()))
    {
        return Err(Error::DuplicateTxHash);
    }

    // Royalties apply to the bundle only if no member has opted out.
    let royalty_enabled = bundle
        .resource_ids
        .iter()
        .all(|id| !VaultRegistry::royalty_opt_out(env, &id));
    let platform_bps = fee_tiers::effective_platform_bps(env, &bundle.creator);
    let split = fee_split_preview::compute_for_creator(
        env,
        amount,
        royalty_enabled,
        Some(platform_bps),
    )?;

    let payment = BundlePayment {
        receipt_id: receipt_id.clone(),
        bundle_id,
        payer,
        creator: bundle.creator.clone(),
        resource_ids: bundle.resource_ids.clone(),
        amount,
        tx_hash: tx_hash.clone(),
        split: split.clone(),
        recorded_at: env.ledger().sequence(),
    };

    let payment_key = AuxKey::BundlePayment(receipt_id.clone());
    env.storage().persistent().set(&payment_key, &payment);
    VaultRegistry::bump_persistent(env, &payment_key);

    let split_key = AuxKey::PaymentFeeSplit(receipt_id.clone());
    env.storage().persistent().set(&split_key, &split);
    VaultRegistry::bump_persistent(env, &split_key);

    let tx_key = DataKey::PaymentTxHash(tx_hash);
    env.storage().persistent().set(&tx_key, &receipt_id);
    VaultRegistry::bump_persistent(env, &tx_key);

    fee_tiers::add_settled_volume(env, &bundle.creator, amount);

    env.events()
        .publish((symbol_short!("bundlepay"), receipt_id), payment.clone());
    Ok(payment)
}

pub(crate) fn get_payment(env: &Env, receipt_id: String) -> Option<BundlePayment> {
    env.storage()
        .persistent()
        .get(&AuxKey::BundlePayment(receipt_id))
}
