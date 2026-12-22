// ─── Single-call registry diagnostics (#409) ────────────────────────────────
//
// `registry_diagnostics()` aggregates identity, pause, fee, pending-admin, and
// catalog state into one read. Each field must equal the value its dedicated
// getter returns, both on a fresh registry and across governance transitions.

fn assert_diagnostics_match_getters(client: &VaultRegistryClient<'_>) {
    let d = client.registry_diagnostics();
    let info = client.registry_info();

    assert_eq!(d.name, info.name);
    assert_eq!(d.version, info.version);
    assert_eq!(d.resource_schema_version, client.resource_schema_version());
    assert_eq!(d.role_capability_version, info.role_capability_version);
    assert_eq!(
        d.network_id,
        client.try_network_id().ok().and_then(|r| r.ok())
    );
    assert_eq!(d.is_paused, client.is_paused());
    assert_eq!(d.pause_until, client.pause_until());
    assert_eq!(d.is_payments_paused, client.is_payments_paused());
    assert_eq!(d.fee_config, client.get_fee_config());
    assert_eq!(d.fee_destination, client.get_fee_destination());
    assert_eq!(d.pending_admin, client.pending_admin());
    assert_eq!(d.pending_admin_expiry, client.pending_admin_expiry());
    assert_eq!(d.count, client.count());
    assert_eq!(d.listed_count, client.listed_count());
}

#[test]
fn registry_diagnostics_matches_getters_on_fresh_registry() {
    let (_env, _creator, client) = setup();
    assert_diagnostics_match_getters(&client);

    let d = client.registry_diagnostics();
    assert_eq!(d.network_id, None);
    assert!(!d.is_paused);
    assert_eq!(d.pause_until, None);
    assert!(!d.is_payments_paused);
    assert_eq!(d.fee_config, None);
    assert_eq!(d.count, 0);
    assert_eq!(d.listed_count, 0);
}

#[test]
fn registry_diagnostics_tracks_pause_fee_and_catalog_transitions() {
    let (env, creator, admin, client) = setup_with_admin();
    assert_diagnostics_match_getters(&client);

    client.set_fee_config(&FeeConfig {
        platform_fee_bps: 1_000,
        royalty_bps: 500,
        fee_recipient: Some(admin.clone()),
    });
    assert_diagnostics_match_getters(&client);
    assert!(client.registry_diagnostics().fee_config.is_some());

    client.set_paused(&admin, &true);
    assert_diagnostics_match_getters(&client);
    assert!(client.registry_diagnostics().is_paused);
    client.set_paused(&admin, &false);

    client.set_payments_paused(&admin, &true);
    assert_diagnostics_match_getters(&client);
    assert!(client.registry_diagnostics().is_payments_paused);
    client.set_payments_paused(&admin, &false);

    let id = String::from_str(&env, "diagres");
    client.register(
        &creator,
        &id,
        &100_000i128,
        &String::from_str(&env, "ipfs://diag"),
        &empty_tags(&env),
    );
    assert_diagnostics_match_getters(&client);
    let d = client.registry_diagnostics();
    assert_eq!(d.count, 1);
    assert_eq!(d.listed_count, 1);
}

#[test]
fn registry_diagnostics_tracks_pending_admin_nomination() {
    let (env, _creator, client) = setup_with_admin();
    let next = Address::generate(&env);
    client.nominate_new_admin(&next);
    assert_diagnostics_match_getters(&client);
    assert_eq!(client.registry_diagnostics().pending_admin, Some(next));
}
