//! Verifiable full-state migration (#413).
//!
//! If a breaking Soroban protocol or schema upgrade forces a new `vault-registry`
//! deployment, the catalog must move without losing data and the operator must
//! be able to prove that it did. This module provides the three pieces needed:
//!
//! 1. **Import window.** `begin_migration` opens an admin-only import window.
//!    While it is open, `import_migrated_resource` accepts full `Resource`
//!    records and rebuilds the catalog, creator, listed-count and tag indexes
//!    for each one. Records must be imported in source catalog order so that
//!    destination catalog indexes match the source.
//! 2. **Irreversible finalization.** `finalize_migration` closes the window.
//!    Once finalized, the import entrypoint refuses every call and the state can
//!    never be reopened.
//! 3. **Digest verification.** `export_state_digest_page` returns a deterministic
//!    SHA-256 chain digest over a bounded page of canonical resource records.
//!    Running it against the source and destination for the same page range
//!    gives bit-identical digests when the migration is lossless.
//!
//! Storage for the migration state lives under `AuxKey::MigrationState`, since
//! `DataKey` is already at the contract-spec variant limit.

use crate::{
    events::{TOPIC_MIGBEGIN, TOPIC_MIGFIN, TOPIC_MIGIMP},
    AuxKey, DataKey, Error, Resource, ResourceState, VaultRegistry, LIST_PAGE_CAP,
    RESOURCE_SCHEMA_VERSION,
};
use soroban_sdk::{contracttype, xdr::ToXdr, Address, Bytes, BytesN, Env};

/// Domain separator mixed into the seed of every state digest page, so a digest
/// can never be confused with another hash over the same bytes.
pub const MIGRATION_DIGEST_DOMAIN: &str = "mindvault-state-digest-v1";

/// Lifecycle of a migration window. Absent storage means no migration has been
/// started, and imports are refused.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MigrationState {
    /// Import entrypoints accept records.
    Importing,
    /// Terminal state. Import entrypoints refuse all records forever.
    Finalized,
}

pub(crate) fn read_state(env: &Env) -> Option<MigrationState> {
    env.storage().instance().get(&AuxKey::MigrationState)
}

/// Open the import window. Idempotent while importing, refused once finalized.
pub(crate) fn begin(env: &Env, admin: &Address) -> Result<(), Error> {
    match read_state(env) {
        Some(MigrationState::Finalized) => Err(Error::MigrationFinalized),
        Some(MigrationState::Importing) => Ok(()),
        None => {
            env.storage()
                .instance()
                .set(&AuxKey::MigrationState, &MigrationState::Importing);
            VaultRegistry::bump_instance(env);
            env.events().publish((TOPIC_MIGBEGIN,), admin.clone());
            Ok(())
        }
    }
}

/// Close the import window permanently. Idempotent once finalized.
pub(crate) fn finalize(env: &Env, admin: &Address) -> Result<(), Error> {
    match read_state(env) {
        None => Err(Error::MigrationNotActive),
        Some(MigrationState::Finalized) => Ok(()),
        Some(MigrationState::Importing) => {
            env.storage()
                .instance()
                .set(&AuxKey::MigrationState, &MigrationState::Finalized);
            VaultRegistry::bump_instance(env);
            env.events().publish((TOPIC_MIGFIN,), admin.clone());
            Ok(())
        }
    }
}

/// Import one migrated resource, rebuilding every index it participates in.
///
/// Integrity checks reject records that a correct source registry could not
/// have produced: a stale schema version, a zero revision, a `listed` flag that
/// disagrees with `state`, tags that are not normalized, or an id that already
/// exists.
pub(crate) fn import(env: &Env, resource: Resource) -> Result<(), Error> {
    match read_state(env) {
        Some(MigrationState::Importing) => {}
        Some(MigrationState::Finalized) => return Err(Error::MigrationFinalized),
        None => return Err(Error::MigrationNotActive),
    }

    if resource.schema_version != RESOURCE_SCHEMA_VERSION
        || resource.version == 0
        || resource.listed != (resource.state == ResourceState::Listed)
    {
        return Err(Error::MigrationIntegrityFailed);
    }
    VaultRegistry::validate_resource_id(&resource.id)?;
    VaultRegistry::validate_price(env, resource.price)?;
    VaultRegistry::validate_metadata_pointer(&resource.metadata)?;
    let norm_tags = VaultRegistry::normalize_and_validate_tags(env, &resource.tags)?;
    if norm_tags != resource.tags {
        return Err(Error::MigrationIntegrityFailed);
    }
    if VaultRegistry::is_reserved_id(&resource.id) {
        return Err(Error::ReservedId);
    }

    let key = DataKey::Resource(resource.id.clone());
    if env.storage().persistent().has(&key) {
        return Err(Error::AlreadyRegistered);
    }

    let count: u32 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
    let next_count = count.checked_add(1).ok_or(Error::CountOverflow)?;
    let next_creator_count = VaultRegistry::creator_count(env, &resource.creator)
        .checked_add(1)
        .ok_or(Error::CountOverflow)?;

    env.storage().persistent().set(&key, &resource);
    VaultRegistry::bump_persistent(env, &key);

    if resource.listed {
        VaultRegistry::bump_listed_count(env, 1);
        VaultRegistry::bump_creator_listed_count(env, &resource.creator, 1);
    }

    let idx_key = DataKey::Index(count);
    env.storage().persistent().set(&idx_key, &resource.id);
    VaultRegistry::bump_persistent(env, &idx_key);
    env.storage().instance().set(&DataKey::Count, &next_count);
    VaultRegistry::bump_instance(env);

    let mut list = VaultRegistry::creator_list(env, &resource.creator);
    list.push_back(resource.id.clone());
    let creator_key = VaultRegistry::creator_key(env, &resource.creator);
    env.storage().persistent().set(&creator_key, &list);
    VaultRegistry::bump_persistent(env, &creator_key);
    VaultRegistry::set_creator_count(env, &resource.creator, next_creator_count);

    VaultRegistry::tag_index_add(env, &norm_tags, &resource.id);
    VaultRegistry::increment_tag_popularity(env, &norm_tags);

    env.events()
        .publish((TOPIC_MIGIMP, resource.id.clone()), resource.version);
    Ok(())
}

/// Deterministic chain digest over catalog indexes `[start, start + page)`.
///
/// The chain starts from `SHA-256(domain || start || page_end)` and then, for
/// each resource in order, sets `acc = SHA-256(acc || SHA-256(xdr(resource)))`.
/// Returns the final accumulator and the next catalog index, or `None` when the
/// page reaches the end of the catalog.
pub(crate) fn export_page(
    env: &Env,
    start: u32,
    limit: u32,
) -> Result<(BytesN<32>, Option<u32>), Error> {
    let count: u32 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
    if start > count {
        return Err(Error::NotFound);
    }
    let page = limit.clamp(1, LIST_PAGE_CAP);
    let end = start.saturating_add(page).min(count);

    let mut seed = Bytes::from_slice(env, MIGRATION_DIGEST_DOMAIN.as_bytes());
    seed.append(&Bytes::from_array(env, &start.to_be_bytes()));
    seed.append(&Bytes::from_array(env, &end.to_be_bytes()));
    let mut acc: [u8; 32] = env.crypto().sha256(&seed).to_array();

    for i in start..end {
        let id: soroban_sdk::String = env
            .storage()
            .persistent()
            .get(&DataKey::Index(i))
            .ok_or(Error::NotFound)?;
        let resource: Resource = env
            .storage()
            .persistent()
            .get(&DataKey::Resource(id))
            .ok_or(Error::NotFound)?;
        let leaf: [u8; 32] = env
            .crypto()
            .sha256(&resource.clone().to_xdr(env))
            .to_array();

        let mut link = Bytes::from_array(env, &acc);
        link.append(&Bytes::from_array(env, &leaf));
        acc = env.crypto().sha256(&link).to_array();
    }

    let next = if end < count { Some(end) } else { None };
    Ok((BytesN::from_array(env, &acc), next))
}
