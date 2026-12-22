// ── Input bounds on public entrypoints (#406) ────────────────────────────────
//
// Every batch input is exercised at 0, 1, max and max+1 elements, and every
// string input at its limits. The over-limit call must return a deterministic
// contract error, not trap the host. Each bound is checked before the
// entrypoint writes any state.
//
// Tag count and tag length are already covered by the `set_tags` tests in
// `test.rs`, so they are not repeated here.

fn bounds_ids(env: &Env, count: u32) -> Vec<String> {
    let mut ids = Vec::new(env);
    for i in 0..count {
        ids.push_back(String::from_str(env, &format!("bnd{i}")));
    }
    ids
}

fn bounds_register_items(env: &Env, prefix: &str, count: u32) -> Vec<BatchRegisterItem> {
    let mut items = Vec::new(env);
    for i in 0..count {
        items.push_back(BatchRegisterItem {
            id: String::from_str(env, &format!("{prefix}{i}")),
            price: 100,
            metadata: String::from_str(env, "ipfs://bounds"),
            tags: empty_tags(env),
            content_hash: None,
        });
    }
    items
}

fn bounds_price_updates(env: &Env, prefix: &str, count: u32) -> Vec<BatchPriceUpdate> {
    let mut updates = Vec::new(env);
    for i in 0..count {
        updates.push_back(BatchPriceUpdate {
            id: String::from_str(env, &format!("{prefix}{i}")),
            new_price: 200,
        });
    }
    updates
}

fn bounds_id_of_len(env: &Env, len: u32) -> String {
    let bytes = std::vec![b'a'; len as usize];
    String::from_bytes(env, &bytes)
}

#[test]
fn read_batches_accept_zero_one_and_max_and_reject_max_plus_one() {
    let (env, _creator, client) = setup();

    for count in [0u32, 1, MAX_BATCH_READ] {
        let ids = bounds_ids(&env, count);
        assert!(
            matches!(client.try_get_many(&ids), Ok(Ok(_))),
            "get_many must accept {count} ids"
        );
        assert!(
            matches!(client.try_get_many_ordered(&ids), Ok(Ok(_))),
            "get_many_ordered must accept {count} ids"
        );
        assert!(
            matches!(client.try_get_owner_many(&ids), Ok(Ok(_))),
            "get_owner_many must accept {count} ids"
        );
        assert!(
            matches!(client.try_exists_many(&ids), Ok(Ok(_))),
            "exists_many must accept {count} ids"
        );
    }

    let over = bounds_ids(&env, MAX_BATCH_READ + 1);
    assert!(matches!(
        client.try_get_many(&over),
        Err(Ok(Error::BatchTooLarge))
    ));
    assert!(matches!(
        client.try_get_many_ordered(&over),
        Err(Ok(Error::BatchTooLarge))
    ));
    assert!(matches!(
        client.try_get_owner_many(&over),
        Err(Ok(Error::BatchTooLarge))
    ));
    assert!(matches!(
        client.try_exists_many(&over),
        Err(Ok(Error::BatchTooLarge))
    ));
}

#[test]
fn state_batch_accepts_max_and_rejects_max_plus_one() {
    let (env, _creator, client) = setup();

    assert!(matches!(
        client.try_get_resource_states(&bounds_ids(&env, 0)),
        Ok(Ok(_))
    ));
    assert!(matches!(
        client.try_get_resource_states(&bounds_ids(&env, MAX_STATE_BATCH)),
        Ok(Ok(_))
    ));
    assert!(matches!(
        client.try_get_resource_states(&bounds_ids(&env, MAX_STATE_BATCH + 1)),
        Err(Ok(Error::BatchTooLarge))
    ));
}

#[test]
fn register_batch_accepts_one_and_max_and_rejects_max_plus_one() {
    for count in [1u32, MAX_BATCH_REGISTER] {
        let (env, creator, client) = setup();
        let items = bounds_register_items(&env, "rbt", count);
        assert!(
            matches!(client.try_register_batch(&creator, &items), Ok(Ok(_))),
            "register_batch must accept {count} items"
        );
        assert_eq!(client.count(), count, "all accepted items must be stored");
    }

    let (env, creator, client) = setup();
    let over = bounds_register_items(&env, "rbo", MAX_BATCH_REGISTER + 1);
    assert!(matches!(
        client.try_register_batch(&creator, &over),
        Err(Ok(Error::BatchTooLarge))
    ));
    assert_eq!(
        client.count(),
        0,
        "an oversized batch must not store any item"
    );
}

#[test]
fn price_batch_accepts_one_and_max_and_rejects_max_plus_one() {
    for count in [1u32, MAX_BATCH_PRICE_UPDATES] {
        let (env, creator, client) = setup();
        for i in 0..count {
            client.register(
                &creator,
                &String::from_str(&env, &format!("pmn{i}")),
                &100i128,
                &String::from_str(&env, "ipfs://bounds"),
                &empty_tags(&env),
            );
        }
        let updates = bounds_price_updates(&env, "pmn", count);
        assert!(
            matches!(client.try_set_price_many(&creator, &updates), Ok(Ok(_))),
            "set_price_many must accept {count} updates"
        );
    }

    let (env, creator, client) = setup();
    let over = bounds_price_updates(&env, "pmo", MAX_BATCH_PRICE_UPDATES + 1);
    assert!(matches!(
        client.try_set_price_many(&creator, &over),
        Err(Ok(Error::BatchTooLarge))
    ));
}

#[test]
fn repair_chunk_accepts_empty_and_rejects_over_cap_before_writing() {
    let (env, _creator, _admin, client) = setup_with_admin();

    assert!(matches!(
        client.try_repair_index_chunk(&bounds_ids(&env, 0), &0u32),
        Ok(Ok(0))
    ));

    let over = bounds_ids(&env, REPAIR_INDEX_CHUNK_CAP + 1);
    assert!(matches!(
        client.try_repair_index_chunk(&over, &0u32),
        Err(Ok(Error::BatchTooLarge))
    ));
    assert_eq!(client.count(), 0, "an oversized chunk must not write index slots");
}

#[test]
fn allowlist_batches_accept_zero_one_and_max_and_reject_max_plus_one() {
    let (env, creator, client) = setup();
    let id = String::from_str(&env, "alwbounds");
    client.register(
        &creator,
        &id,
        &100i128,
        &String::from_str(&env, "ipfs://alw"),
        &empty_tags(&env),
    );

    for count in [0u32, 1, MAX_ALLOWLIST_BATCH] {
        let mut buyers = Vec::new(&env);
        for _ in 0..count {
            buyers.push_back(Address::generate(&env));
        }
        assert!(
            matches!(
                client.try_grant_buyer_access(&id, &buyers),
                Ok(Ok(()))
            ),
            "grant_buyer_access must accept {count} buyers"
        );
        assert!(
            matches!(
                client.try_revoke_buyer_access(&id, &buyers),
                Ok(Ok(()))
            ),
            "revoke_buyer_access must accept {count} buyers"
        );
    }

    let mut over = Vec::new(&env);
    for _ in 0..(MAX_ALLOWLIST_BATCH + 1) {
        over.push_back(Address::generate(&env));
    }
    assert!(matches!(
        client.try_grant_buyer_access(&id, &over),
        Err(Ok(Error::BatchTooLarge))
    ));
    assert!(matches!(
        client.try_revoke_buyer_access(&id, &over),
        Err(Ok(Error::BatchTooLarge))
    ));
}

#[test]
fn resource_id_accepts_max_length_and_rejects_empty_and_max_plus_one() {
    let (env, _creator, client) = setup();

    // A max-length id is well-formed: the lookup succeeds validation and
    // reports the absent resource instead of an input error.
    assert_eq!(
        client.try_get(&bounds_id_of_len(&env, MAX_RESOURCE_ID_LEN)),
        Err(Ok(Error::NotFound))
    );
    assert!(matches!(
        client.try_get(&bounds_id_of_len(&env, MAX_RESOURCE_ID_LEN + 1)),
        Err(Ok(Error::InvalidResourceId))
    ));
    assert!(matches!(
        client.try_get(&bounds_id_of_len(&env, 0)),
        Err(Ok(Error::InvalidResourceId))
    ));
}

#[test]
fn metadata_accepts_max_length_and_rejects_empty_and_max_plus_one() {
    let (env, creator, client) = setup();

    assert!(matches!(
        client.try_register(
            &creator,
            &String::from_str(&env, "mdbndmax"),
            &100i128,
            &metadata_of_len(&env, MAX_METADATA_POINTER_LEN),
            &empty_tags(&env),
        ),
        Ok(Ok(()))
    ));
    assert!(matches!(
        client.try_register(
            &creator,
            &String::from_str(&env, "mdbndover"),
            &100i128,
            &metadata_of_len(&env, MAX_METADATA_POINTER_LEN + 1),
            &empty_tags(&env),
        ),
        Err(Ok(Error::MetadataTooLong))
    ));
    assert!(matches!(
        client.try_register(
            &creator,
            &String::from_str(&env, "mdbndempty"),
            &100i128,
            &String::from_str(&env, ""),
            &empty_tags(&env),
        ),
        Err(Ok(Error::EmptyMetadata))
    ));
}
