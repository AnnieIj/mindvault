// ─── Metadata revision provenance log (#410) ────────────────────────────────
//
// Each primary-pointer change appends an immutable `MetadataRevision` to a
// bounded ring of at most `MAX_METADATA_REVISIONS` entries. These tests cover
// monotonic numbering, newest-first ordering, ring wraparound, frozen-metadata
// immutability, and the storage footprint bound.

fn revision_metadata(env: &Env, n: u32) -> String {
    String::from_str(env, &std::format!("ipfs://revision-{n}"))
}

fn register_for_revisions<'a>() -> (Env, Address, String, VaultRegistryClient<'a>) {
    let (env, creator, client) = setup();
    let id = String::from_str(&env, "revlog");
    client.register(
        &creator,
        &id,
        &100_000i128,
        &revision_metadata(&env, 0),
        &empty_tags(&env),
    );
    (env, creator, id, client)
}

#[test]
fn metadata_history_is_empty_before_any_update() {
    let (_env, _creator, id, client) = register_for_revisions();
    assert_eq!(client.get_metadata_history(&id, &10u32).len(), 0);
    assert_eq!(client.get_metadata_history(&id, &0u32).len(), 0);
}

#[test]
fn each_update_appends_monotonic_revision_newest_first() {
    let (env, _creator, id, client) = register_for_revisions();
    client.update_metadata(&id, &revision_metadata(&env, 1));
    client.update_metadata(&id, &revision_metadata(&env, 2));

    let history = client.get_metadata_history(&id, &10u32);
    assert_eq!(history.len(), 2);
    assert_eq!(history.get(0).unwrap().revision, 2);
    assert_eq!(history.get(1).unwrap().revision, 1);
    assert_eq!(history.get(0).unwrap().ledger_ts, env.ledger().timestamp());
    assert_ne!(
        history.get(0).unwrap().metadata_uri_hash,
        history.get(1).unwrap().metadata_uri_hash,
        "distinct pointers must produce distinct digests"
    );
}

#[test]
fn metadata_history_respects_limit() {
    let (env, _creator, id, client) = register_for_revisions();
    for n in 1..=4 {
        client.update_metadata(&id, &revision_metadata(&env, n));
    }
    let history = client.get_metadata_history(&id, &2u32);
    assert_eq!(history.len(), 2);
    assert_eq!(history.get(0).unwrap().revision, 4);
    assert_eq!(history.get(1).unwrap().revision, 3);
}

#[test]
fn metadata_history_ring_evicts_oldest_at_cap() {
    let (env, _creator, id, client) = register_for_revisions();
    let total = MAX_METADATA_REVISIONS + 2;
    for n in 1..=total {
        client.update_metadata(&id, &revision_metadata(&env, n));
    }

    let history = client.get_metadata_history(&id, &100u32);
    assert_eq!(history.len(), MAX_METADATA_REVISIONS);
    // Newest first: revisions total, total-1, ..., total - cap + 1.
    for i in 0..history.len() {
        assert_eq!(history.get(i).unwrap().revision, total - i);
    }
    assert_eq!(
        history.get(MAX_METADATA_REVISIONS - 1).unwrap().revision,
        total - MAX_METADATA_REVISIONS + 1
    );
}

#[test]
fn metadata_history_limit_is_capped_at_ring_size() {
    let (env, _creator, id, client) = register_for_revisions();
    for n in 1..=(MAX_METADATA_REVISIONS + 3) {
        client.update_metadata(&id, &revision_metadata(&env, n));
    }
    assert_eq!(
        client.get_metadata_history(&id, &u32::MAX).len(),
        MAX_METADATA_REVISIONS
    );
}

#[test]
fn frozen_metadata_rejects_updates_and_leaves_history_untouched() {
    let (env, _creator, id, client) = register_for_revisions();
    client.update_metadata(&id, &revision_metadata(&env, 1));
    client.freeze_metadata(&id);

    assert!(client
        .try_update_metadata(&id, &revision_metadata(&env, 2))
        .is_err());
    let history = client.get_metadata_history(&id, &10u32);
    assert_eq!(history.len(), 1);
    assert_eq!(history.get(0).unwrap().revision, 1);
}

#[test]
fn set_metadata_pointers_appends_only_when_primary_changes() {
    let (env, _creator, id, client) = register_for_revisions();
    let mut pointers = Vec::new(&env);
    pointers.push_back(revision_metadata(&env, 0));
    pointers.push_back(String::from_str(&env, "ipfs://mirror"));
    client.set_metadata_pointers(&id, &pointers, &0u32);
    assert_eq!(client.get_metadata_history(&id, &10u32).len(), 0);

    let mut swapped = Vec::new(&env);
    swapped.push_back(String::from_str(&env, "ipfs://mirror"));
    swapped.push_back(revision_metadata(&env, 0));
    client.set_metadata_pointers(&id, &swapped, &0u32);

    let history = client.get_metadata_history(&id, &10u32);
    assert_eq!(history.len(), 1);
    assert_eq!(history.get(0).unwrap().revision, 1);
}

#[test]
fn metadata_history_rejects_unknown_resource() {
    let (env, _creator, _id, client) = register_for_revisions();
    let missing = String::from_str(&env, "doesnotexist");
    assert!(client.try_get_metadata_history(&missing, &5u32).is_err());
}

#[test]
fn metadata_revision_log_stays_within_storage_bound() {
    let (env, _creator, id, client) = register_for_revisions();
    for n in 1..=(MAX_METADATA_REVISIONS * 2) {
        client.update_metadata(&id, &revision_metadata(&env, n));
    }

    let key = DataKey::MetadataRevisions(id.clone());
    let stored: Option<soroban_sdk::Val> =
        env.as_contract(&client.address, || env.storage().persistent().get(&key));
    let value_bytes = xdr_len(&env, stored.expect("revision log must exist"));
    // Ten revisions with a 32-byte digest each stay well under 4 KiB of XDR.
    assert!(
        value_bytes <= 4096,
        "metadata revision log is {value_bytes} XDR bytes; expected <= 4096"
    );
}
