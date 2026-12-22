// ─── Verifiable full-state migration (#413) ───────────────────────────────────
//
// Source and destination are two registry instances in the same test env. The
// source holds the catalog; the destination imports each record in catalog
// order and must reproduce the source digest bit-for-bit.

fn register_source_catalog<'a>(
    env: &Env,
    client: &VaultRegistryClient<'a>,
    creator: &Address,
) -> [String; 3] {
    let ids = [
        String::from_str(env, "migrec1"),
        String::from_str(env, "migrec2"),
        String::from_str(env, "migrec3"),
    ];
    for id in ids.iter() {
        client.register(
            creator,
            id,
            &100i128,
            &String::from_str(env, "ipfs://migrate"),
            &empty_tags(env),
        );
    }
    ids
}

fn new_destination<'a>(env: &Env, admin: &Address) -> VaultRegistryClient<'a> {
    let dst_id = env.register(VaultRegistry, ());
    let dst = VaultRegistryClient::new(env, &dst_id);
    dst.nominate_new_admin(admin);
    dst
}

#[test]
fn migration_import_refused_before_begin() {
    let (env, creator, admin, src) = setup_with_admin();
    let ids = register_source_catalog(&env, &src, &creator);
    let record = src.get(&ids[0]);
    let dst = new_destination(&env, &admin);

    assert_eq!(
        dst.try_import_migrated_resource(&admin, &record),
        Err(Ok(Error::MigrationNotActive))
    );
    assert_eq!(dst.migration_state(), None);
}

#[test]
fn migration_lossless_copy_digests_match() {
    let (env, creator, admin, src) = setup_with_admin();
    let ids = register_source_catalog(&env, &src, &creator);
    let dst = new_destination(&env, &admin);

    dst.begin_migration(&admin);
    for id in ids.iter() {
        dst.import_migrated_resource(&admin, &src.get(id));
    }

    let (src_digest, src_next) = src.export_state_digest_page(&0, &10);
    let (dst_digest, dst_next) = dst.export_state_digest_page(&0, &10);
    assert_eq!(src_digest, dst_digest);
    assert_eq!(src_next, None);
    assert_eq!(dst_next, None);
}

#[test]
fn migration_digest_detects_mismatch() {
    let (env, creator, admin, src) = setup_with_admin();
    let ids = register_source_catalog(&env, &src, &creator);
    let dst = new_destination(&env, &admin);

    dst.begin_migration(&admin);
    for id in ids.iter() {
        let mut record = src.get(id);
        if *id == ids[1] {
            record.price += 1;
        }
        dst.import_migrated_resource(&admin, &record);
    }

    let (src_digest, _) = src.export_state_digest_page(&0, &10);
    let (dst_digest, _) = dst.export_state_digest_page(&0, &10);
    assert_ne!(src_digest, dst_digest);
}

#[test]
fn migration_finalize_is_irreversible() {
    let (env, creator, admin, src) = setup_with_admin();
    let ids = register_source_catalog(&env, &src, &creator);
    let record = src.get(&ids[0]);
    let dst = new_destination(&env, &admin);

    dst.begin_migration(&admin);
    dst.finalize_migration(&admin);
    assert_eq!(dst.migration_state(), Some(MigrationState::Finalized));

    assert_eq!(
        dst.try_import_migrated_resource(&admin, &record),
        Err(Ok(Error::MigrationFinalized))
    );
    assert_eq!(
        dst.try_begin_migration(&admin),
        Err(Ok(Error::MigrationFinalized))
    );
}

#[test]
fn migration_rejects_listed_state_mismatch() {
    let (env, creator, admin, src) = setup_with_admin();
    let ids = register_source_catalog(&env, &src, &creator);
    let dst = new_destination(&env, &admin);
    dst.begin_migration(&admin);

    let mut record = src.get(&ids[0]);
    record.listed = false; // state remains Listed: inconsistent
    assert_eq!(
        dst.try_import_migrated_resource(&admin, &record),
        Err(Ok(Error::MigrationIntegrityFailed))
    );
}
