// ─── Cross-role authorization matrix (#411) ─────────────────────────────────
//
// Covers the role-gated mutating entrypoints: admin-only governance calls and
// verifier, moderator, and settler actions. Two properties are checked:
//   1. Without a signature from the required role, the call is rejected
//      (strict auth, no mocks).
//   2. With a signature from a non-permitted role, the call is rejected with
//      that role's error. The permitted role is accepted.

/// A registry with strict auth enforcement. The admin is bootstrapped through
/// a single mocked call; every later call uses the default strict mode.
fn strict_registry<'a>() -> (Env, Address, VaultRegistryClient<'a>) {
    let env = Env::default();
    let contract_id = env.register(VaultRegistry, ());
    let client = VaultRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    client.mock_all_auths().nominate_new_admin(&admin);
    (env, admin, client)
}

#[test]
fn admin_only_entrypoints_reject_unauthenticated_callers() {
    let (env, admin, client) = strict_registry();
    let stranger = Address::generate(&env);
    let fee = FeeConfig {
        platform_fee_bps: 1_000,
        royalty_bps: 500,
        fee_recipient: Some(admin.clone()),
    };

    assert!(client.try_set_fee_config(&fee).is_err());
    assert!(client.try_add_verifier(&stranger).is_err());
    assert!(client.try_add_moderator(&stranger).is_err());
    assert!(client.try_add_settler(&stranger).is_err());
    assert!(client.try_set_paused(&admin, &true).is_err());
    assert!(client.try_set_refund_window(&admin, &100u32).is_err());
    assert!(client.try_set_recovery_admin(&Some(stranger.clone())).is_err());

    // Rejected calls must leave no trace.
    assert_eq!(client.get_fee_config(), None);
    assert!(!client.is_verifier(&stranger));
    assert!(!client.is_moderator(&stranger));
    assert!(!client.is_settler(&stranger));
    assert!(!client.is_paused());
}

#[test]
fn role_actions_reject_unauthenticated_callers() {
    let (env, _admin, client) = strict_registry();
    let stranger = Address::generate(&env);
    let id = String::from_str(&env, "unauthres");
    let receipt = String::from_str(&env, "unauthrcpt");

    // Each role's `require_auth` runs before any role or resource lookup, so
    // these fail on authorization alone, even though nothing is registered.
    assert!(client
        .try_set_verification_status(&id, &stranger, &VerificationStatus::Verified, &None)
        .is_err());
    assert!(client
        .try_revoke_attestation(&id, &stranger, &String::from_str(&env, "reason"))
        .is_err());
    assert!(client
        .try_flag_resource(&id, &stranger, &FlagReason::Spam)
        .is_err());
    assert!(client.try_settle_payment(&stranger, &receipt).is_err());
}

#[test]
fn admin_only_entrypoints_accept_the_current_admin() {
    let (env, admin, client) = strict_registry();
    let verifier = Address::generate(&env);

    client.mock_all_auths().add_verifier(&verifier);
    assert!(client.is_verifier(&verifier));

    client.mock_all_auths().set_paused(&admin, &true);
    assert!(client.is_paused());
    client.mock_all_auths().set_paused(&admin, &false);
    assert!(!client.is_paused());
}

#[test]
fn role_gated_entrypoints_reject_every_non_permitted_role() {
    let (env, creator, admin, client) = setup_with_admin();
    let verifier = Address::generate(&env);
    let moderator = Address::generate(&env);
    let settler = Address::generate(&env);
    let stranger = Address::generate(&env);
    client.add_verifier(&verifier);
    client.add_moderator(&moderator);
    client.add_settler(&settler);

    let id = String::from_str(&env, "authmatrix");
    client.register(
        &creator,
        &id,
        &100_000i128,
        &String::from_str(&env, "ipfs://auth-matrix"),
        &empty_tags(&env),
    );
    let receipt = String::from_str(&env, "authrcpt");
    let reason = String::from_str(&env, "reason");

    // Verifier-only: everyone else is refused with NotVerifier.
    for caller in [&creator, &admin, &moderator, &settler, &stranger] {
        assert_eq!(
            client.try_set_verification_status(
                &id,
                caller,
                &VerificationStatus::Verified,
                &None
            ),
            Err(Ok(Error::NotVerifier)),
        );
        assert!(client.try_revoke_attestation(&id, caller, &reason).is_err());
    }

    // Moderator-only: everyone else is refused with Unauthorized.
    for caller in [&creator, &admin, &verifier, &settler, &stranger] {
        assert_eq!(
            client.try_flag_resource(&id, caller, &FlagReason::Spam),
            Err(Ok(Error::Unauthorized)),
        );
    }

    // Settler-only: everyone else is refused with NotSettler.
    for caller in [&creator, &admin, &verifier, &moderator, &stranger] {
        assert_eq!(
            client.try_settle_payment(caller, &receipt),
            Err(Ok(Error::NotSettler)),
        );
    }
}

#[test]
fn role_gated_entrypoints_accept_their_permitted_role() {
    let (env, creator, _admin, client) = setup_with_admin();
    let verifier = Address::generate(&env);
    let moderator = Address::generate(&env);
    let settler = Address::generate(&env);
    client.add_verifier(&verifier);
    client.add_moderator(&moderator);
    client.add_settler(&settler);

    let id = String::from_str(&env, "authpermit");
    client.register(
        &creator,
        &id,
        &100_000i128,
        &String::from_str(&env, "ipfs://auth-permit"),
        &empty_tags(&env),
    );
    let receipt = String::from_str(&env, "permitrcpt");

    // The permitted role passes the role gate. Later checks (resource state,
    // receipt existence) may still reject the call, so only the role error is
    // ruled out here.
    assert_ne!(
        client.try_set_verification_status(&id, &verifier, &VerificationStatus::Verified, &None),
        Err(Ok(Error::NotVerifier)),
    );
    assert_ne!(
        client.try_flag_resource(&id, &moderator, &FlagReason::Spam),
        Err(Ok(Error::Unauthorized)),
    );
    assert_ne!(
        client.try_settle_payment(&settler, &receipt),
        Err(Ok(Error::NotSettler)),
    );
}
