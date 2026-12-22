// ── Deterministic WASM upgrade authorization hook (#395) ─────────────────────
//
// `propose_wasm_upgrade` stores a `PendingWasmUpgrade` with a mandatory
// timelock delay (`WASM_UPGRADE_MIN_DELAY_LEDGERS`).
// `execute_wasm_upgrade(admin, false)` enforces the delay; calling before
// `executable_at` returns `UpgradeTimelockActive`.
// `execute_wasm_upgrade(admin, true)` is an emergency bypass requiring both
// admin and recovery_admin to authorize.
// `cancel_wasm_upgrade` may be called by either admin or recovery_admin.

fn setup_with_dual_admin<'a>() -> (Env, Address, Address, VaultRegistryClient<'a>) {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(VaultRegistry, ());
    let client = VaultRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let recovery = Address::generate(&env);
    client.bootstrap_dual_admin(&admin, &recovery);
    (env, admin, recovery, client)
}

fn dummy_hash(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[42u8; 32])
}

// ── propose_wasm_upgrade ──────────────────────────────────────────────────────

#[test]
fn propose_wasm_upgrade_stores_proposal_with_correct_timelock() {
    let (env, admin, _recovery, client) = setup_with_dual_admin();
    let hash = dummy_hash(&env);

    client.propose_wasm_upgrade(&admin, &hash);

    let proposal = client
        .pending_wasm_upgrade()
        .expect("proposal must be stored");
    assert_eq!(proposal.wasm_hash, hash);
    assert_eq!(proposal.proposer, admin);
    let now = env.ledger().sequence();
    assert_eq!(proposal.proposed_at, now);
    assert_eq!(
        proposal.executable_at,
        now + WASM_UPGRADE_MIN_DELAY_LEDGERS
    );
}

#[test]
fn propose_wasm_upgrade_emits_upgprop_event() {
    let (env, admin, _recovery, client) = setup_with_dual_admin();
    let hash = dummy_hash(&env);

    client.propose_wasm_upgrade(&admin, &hash);

    let events = env.events().all();
    // 2 from bootstrap_dual_admin + 1 from propose
    assert!(events.len() >= 1);
    let (_, topics, data) = events.last().unwrap();
    let sym: Symbol = Symbol::try_from_val(&env, &topics.get(0).unwrap()).unwrap();
    assert_eq!(sym, Symbol::new(&env, "upgprop"));
    let payload = WasmUpgradeProposed::try_from_val(&env, &data).unwrap();
    assert_eq!(payload.wasm_hash, hash);
    assert_eq!(payload.proposer, admin);
}

#[test]
fn propose_wasm_upgrade_requires_admin_auth() {
    let env = Env::default();
    let contract_id = env.register(VaultRegistry, ());
    let client = VaultRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let recovery = Address::generate(&env);
    let stranger = Address::generate(&env);
    client.mock_all_auths().bootstrap_dual_admin(&admin, &recovery);

    let hash = dummy_hash(&env);

    // Stranger cannot propose.
    assert_eq!(
        client
            .mock_auths(&[])
            .try_propose_wasm_upgrade(&stranger, &hash),
        Err(Ok(Error::Unauthorized))
    );

    // Admin can propose.
    let invoke = MockAuthInvoke {
        contract: &client.address,
        fn_name: "propose_wasm_upgrade",
        args: (admin.clone(), hash.clone()).into_val(&env),
        sub_invokes: &[],
    };
    client
        .mock_auths(&[MockAuth {
            address: &admin,
            invoke: &invoke,
        }])
        .propose_wasm_upgrade(&admin, &hash);

    assert!(client.pending_wasm_upgrade().is_some());
}

#[test]
fn propose_wasm_upgrade_before_admin_bootstrap_returns_admin_not_set() {
    let (env, _creator, client) = setup();
    let stranger = Address::generate(&env);
    let hash = dummy_hash(&env);

    assert_eq!(
        client.try_propose_wasm_upgrade(&stranger, &hash),
        Err(Ok(Error::AdminNotSet))
    );
}

#[test]
fn propose_wasm_upgrade_overwrites_existing_proposal() {
    let (env, admin, _recovery, client) = setup_with_dual_admin();
    let hash1 = BytesN::from_array(&env, &[1u8; 32]);
    let hash2 = BytesN::from_array(&env, &[2u8; 32]);

    client.propose_wasm_upgrade(&admin, &hash1);
    client.propose_wasm_upgrade(&admin, &hash2);

    let proposal = client.pending_wasm_upgrade().unwrap();
    assert_eq!(proposal.wasm_hash, hash2, "second proposal must replace first");
}

// ── cancel_wasm_upgrade ───────────────────────────────────────────────────────

#[test]
fn cancel_wasm_upgrade_clears_proposal_and_emits_event() {
    let (env, admin, _recovery, client) = setup_with_dual_admin();
    let hash = dummy_hash(&env);

    client.propose_wasm_upgrade(&admin, &hash);
    assert!(client.pending_wasm_upgrade().is_some());

    client.cancel_wasm_upgrade(&admin);

    assert!(
        client.pending_wasm_upgrade().is_none(),
        "pending proposal must be cleared after cancel"
    );

    let events = env.events().all();
    let (_, topics, data) = events.last().unwrap();
    let sym: Symbol = Symbol::try_from_val(&env, &topics.get(0).unwrap()).unwrap();
    assert_eq!(sym, Symbol::new(&env, "upgcancel"));
    let payload = WasmUpgradeCancelled::try_from_val(&env, &data).unwrap();
    assert_eq!(payload.wasm_hash, hash);
    assert_eq!(payload.cancelled_by, admin);
}

#[test]
fn cancel_wasm_upgrade_allowed_by_recovery_admin() {
    let (env, admin, recovery, client) = setup_with_dual_admin();
    let hash = dummy_hash(&env);

    client.propose_wasm_upgrade(&admin, &hash);
    client.cancel_wasm_upgrade(&recovery);

    assert!(
        client.pending_wasm_upgrade().is_none(),
        "recovery_admin can cancel an upgrade proposal"
    );
}

#[test]
fn cancel_wasm_upgrade_returns_no_upgrade_pending_when_nothing_pending() {
    let (env, admin, _recovery, client) = setup_with_dual_admin();

    assert_eq!(
        client.try_cancel_wasm_upgrade(&admin),
        Err(Ok(Error::NoUpgradePending))
    );
}

#[test]
fn cancel_wasm_upgrade_requires_admin_or_recovery_auth() {
    let env = Env::default();
    let contract_id = env.register(VaultRegistry, ());
    let client = VaultRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let recovery = Address::generate(&env);
    let stranger = Address::generate(&env);
    client.mock_all_auths().bootstrap_dual_admin(&admin, &recovery);
    client.mock_all_auths().propose_wasm_upgrade(&admin, &dummy_hash(&env));

    // Stranger cannot cancel.
    assert_eq!(
        client
            .mock_auths(&[])
            .try_cancel_wasm_upgrade(&stranger),
        Err(Ok(Error::Unauthorized))
    );
    // Proposal should still be there.
    assert!(client.pending_wasm_upgrade().is_some());
}

// ── execute_wasm_upgrade (normal path — timelock enforced) ───────────────────

#[test]
fn execute_wasm_upgrade_before_executable_at_returns_timelock_active() {
    let (env, admin, _recovery, client) = setup_with_dual_admin();
    let hash = dummy_hash(&env);

    client.propose_wasm_upgrade(&admin, &hash);

    // One ledger before executable_at: must be rejected.
    let proposal = client.pending_wasm_upgrade().unwrap();
    env.ledger()
        .set_sequence_number(proposal.executable_at - 1);

    assert_eq!(
        client.try_execute_wasm_upgrade(&admin, &false),
        Err(Ok(Error::UpgradeTimelockActive))
    );
    // Proposal must still be in place.
    assert!(client.pending_wasm_upgrade().is_some());
}

#[test]
fn execute_wasm_upgrade_returns_no_upgrade_pending_when_nothing_pending() {
    let (env, admin, _recovery, client) = setup_with_dual_admin();

    assert_eq!(
        client.try_execute_wasm_upgrade(&admin, &false),
        Err(Ok(Error::NoUpgradePending))
    );
}

#[test]
fn execute_wasm_upgrade_requires_admin_auth() {
    let env = Env::default();
    let contract_id = env.register(VaultRegistry, ());
    let client = VaultRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let recovery = Address::generate(&env);
    let stranger = Address::generate(&env);
    client.mock_all_auths().bootstrap_dual_admin(&admin, &recovery);
    client
        .mock_all_auths()
        .propose_wasm_upgrade(&admin, &dummy_hash(&env));

    let proposal = client.pending_wasm_upgrade().unwrap();
    env.ledger().set_sequence_number(proposal.executable_at);

    // Stranger cannot execute even after the timelock.
    assert_eq!(
        client
            .mock_auths(&[])
            .try_execute_wasm_upgrade(&stranger, &false),
        Err(Ok(Error::Unauthorized))
    );
}

// ── execute_wasm_upgrade (emergency bypass) ───────────────────────────────────

#[test]
fn emergency_execute_wasm_upgrade_returns_recovery_admin_not_set_without_dual_key() {
    let (env, _creator, client) = setup();
    let admin = Address::generate(&env);
    client.nominate_new_admin(&admin);

    // Single-key deployment has no recovery_admin.
    assert_eq!(client.recovery_admin(), None);

    client.propose_wasm_upgrade(&admin, &dummy_hash(&env));

    assert_eq!(
        client.try_execute_wasm_upgrade(&admin, &true),
        Err(Ok(Error::RecoveryAdminNotSet))
    );
}

#[test]
fn pending_wasm_upgrade_returns_none_when_no_proposal_exists() {
    let (_, _, _, client) = setup_with_dual_admin();

    assert!(
        client.pending_wasm_upgrade().is_none(),
        "no proposal should be stored after bootstrap alone"
    );
}

#[test]
fn timelock_boundary_is_inclusive_at_executable_at() {
    // Calling exactly at executable_at (not one past) must succeed.
    // We can only verify that UpgradeTimelockActive is NOT returned; the
    // actual update_current_contract_wasm syscall will trap in test because
    // no real WASM blob is registered, so we expect a host/wasm error — not
    // UpgradeTimelockActive.  We use try_ and check the error is not the
    // timelock sentinel.
    let (env, admin, _recovery, client) = setup_with_dual_admin();
    client.propose_wasm_upgrade(&admin, &dummy_hash(&env));

    let proposal = client.pending_wasm_upgrade().unwrap();
    env.ledger().set_sequence_number(proposal.executable_at);

    let result = client.try_execute_wasm_upgrade(&admin, &false);
    // The timelock must not be the reason for failure.
    assert_ne!(result, Err(Ok(Error::UpgradeTimelockActive)));
    // The proposal should be cleared (the event was emitted) before the WASM
    // swap; whether the swap itself traps is a host concern.
    // Because the host may panic, we do not assert on pending_wasm_upgrade here.
}
