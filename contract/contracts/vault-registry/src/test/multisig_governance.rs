// ─── M-of-N admin governance (#416) ───────────────────────────────────────────
//
// With governance enabled, gated admin actions must run through a proposal that
// reaches the threshold. These tests cover quorum, duplicate approvals,
// revocation, expiry, signer rotation, and config validation.

fn gov_config(env: &Env, signers: &[Address], threshold: u32, ttl: u32) -> GovernanceConfig {
    let mut list = Vec::new(env);
    for s in signers {
        list.push_back(s.clone());
    }
    GovernanceConfig {
        threshold,
        signers: list,
        proposal_ttl_ledgers: ttl,
    }
}

fn gov_setup_2_of_3<'a>() -> (
    Env,
    Address,
    Address,
    Address,
    Address,
    VaultRegistryClient<'a>,
) {
    let (env, _creator, admin, client) = setup_with_admin();
    let s1 = Address::generate(&env);
    let s2 = Address::generate(&env);
    let s3 = Address::generate(&env);
    let config = gov_config(&env, &[s1.clone(), s2.clone(), s3.clone()], 2, 100);
    client.enable_governance(&config);
    (env, admin, s1, s2, s3, client)
}

#[test]
fn gated_admin_actions_require_proposal_once_governance_enabled() {
    let (env, admin, _s1, _s2, _s3, client) = gov_setup_2_of_3();
    assert_eq!(
        client.try_set_paused(&admin, &true),
        Err(Ok(Error::MultisigRequired))
    );
    assert_eq!(
        client.try_upgrade_wasm(&admin, &BytesN::from_array(&env, &[7u8; 32])),
        Err(Ok(Error::MultisigRequired))
    );
    assert!(!client.is_paused());
}

#[test]
fn two_of_three_quorum_executes_action() {
    let (_env, _admin, s1, s2, _s3, client) = gov_setup_2_of_3();
    let id = client.propose_admin_action(&s1, &AdminAction::SetPaused(true));
    // Proposer's approval alone is below threshold 2.
    assert_eq!(
        client.try_execute_admin_action(&s1, &id),
        Err(Ok(Error::ThresholdNotMet))
    );
    client.approve_admin_action(&s2, &id);
    client.execute_admin_action(&s2, &id);
    assert!(client.is_paused());
    let proposal = client.get_admin_proposal(&id).unwrap();
    assert!(proposal.executed);
}

#[test]
fn duplicate_approval_is_rejected() {
    let (_env, _admin, s1, s2, _s3, client) = gov_setup_2_of_3();
    let id = client.propose_admin_action(&s1, &AdminAction::SetPaused(true));
    client.approve_admin_action(&s2, &id);
    assert_eq!(
        client.try_approve_admin_action(&s2, &id),
        Err(Ok(Error::DuplicateApproval))
    );
    // Proposer approved automatically, so approving again is also a duplicate.
    assert_eq!(
        client.try_approve_admin_action(&s1, &id),
        Err(Ok(Error::DuplicateApproval))
    );
}

#[test]
fn revoke_withdraws_approval_below_threshold() {
    let (_env, _admin, s1, s2, _s3, client) = gov_setup_2_of_3();
    let id = client.propose_admin_action(&s1, &AdminAction::SetPaused(true));
    client.approve_admin_action(&s2, &id);
    client.revoke_approval(&s2, &id);
    assert_eq!(
        client.try_revoke_approval(&s2, &id),
        Err(Ok(Error::ApprovalNotFound))
    );
    assert_eq!(
        client.try_execute_admin_action(&s1, &id),
        Err(Ok(Error::ThresholdNotMet))
    );
}

#[test]
fn expired_proposal_cannot_execute() {
    let (env, _admin, s1, s2, _s3, client) = gov_setup_2_of_3();
    let id = client.propose_admin_action(&s1, &AdminAction::SetPaused(true));
    client.approve_admin_action(&s2, &id);
    env.ledger()
        .with_mut(|li| li.sequence_number += 101);
    assert_eq!(
        client.try_execute_admin_action(&s1, &id),
        Err(Ok(Error::ProposalExpired))
    );
}

#[test]
fn executed_proposal_cannot_run_twice() {
    let (_env, _admin, s1, s2, _s3, client) = gov_setup_2_of_3();
    let id = client.propose_admin_action(&s1, &AdminAction::SetPaused(true));
    client.approve_admin_action(&s2, &id);
    client.execute_admin_action(&s1, &id);
    assert_eq!(
        client.try_execute_admin_action(&s2, &id),
        Err(Ok(Error::ProposalAlreadyExecuted))
    );
}

#[test]
fn non_signer_cannot_propose_or_approve() {
    let (env, _admin, s1, s2, _s3, client) = gov_setup_2_of_3();
    let outsider = Address::generate(&env);
    assert_eq!(
        client.try_propose_admin_action(&outsider, &AdminAction::SetPaused(true)),
        Err(Ok(Error::NotGovernanceSigner))
    );
    let id = client.propose_admin_action(&s1, &AdminAction::SetPaused(true));
    assert_eq!(
        client.try_approve_admin_action(&outsider, &id),
        Err(Ok(Error::NotGovernanceSigner))
    );
    assert_eq!(
        client.try_approve_admin_action(&s2, &(id + 99)),
        Err(Ok(Error::ProposalNotFound))
    );
}

#[test]
fn signer_rotation_invalidates_removed_signers_approvals() {
    let (env, _admin, s1, s2, s3, client) = gov_setup_2_of_3();
    // Rotate to {s2, s3} with threshold 2 via a proposal approved by s1 and s2.
    let rotate = AdminAction::ReplaceGovernance(gov_config(
        &env,
        &[s2.clone(), s3.clone()],
        2,
        100,
    ));
    let rotate_id = client.propose_admin_action(&s1, &rotate);
    client.approve_admin_action(&s2, &rotate_id);
    client.execute_admin_action(&s2, &rotate_id);
    assert_eq!(client.governance_config().unwrap().signers.len(), 2);

    // s1 is no longer a signer and cannot approve.
    let id = client.propose_admin_action(&s2, &AdminAction::SetPaused(true));
    assert_eq!(
        client.try_approve_admin_action(&s1, &id),
        Err(Ok(Error::NotGovernanceSigner))
    );
    client.approve_admin_action(&s3, &id);
    client.execute_admin_action(&s3, &id);
    assert!(client.is_paused());
}

#[test]
fn disable_governance_restores_direct_admin_calls() {
    let (_env, admin, s1, s2, _s3, client) = gov_setup_2_of_3();
    let id = client.propose_admin_action(&s1, &AdminAction::DisableGovernance);
    client.approve_admin_action(&s2, &id);
    client.execute_admin_action(&s1, &id);
    assert!(client.governance_config().is_none());
    client.set_paused(&admin, &true);
    assert!(client.is_paused());
}

#[test]
fn invalid_governance_configs_are_rejected() {
    let (env, _creator, _admin, client) = setup_with_admin();
    let a = Address::generate(&env);
    let b = Address::generate(&env);
    // threshold above signer count
    assert_eq!(
        client.try_enable_governance(&gov_config(&env, &[a.clone(), b.clone()], 3, 10)),
        Err(Ok(Error::InvalidGovernanceConfig))
    );
    // zero threshold
    assert_eq!(
        client.try_enable_governance(&gov_config(&env, &[a.clone(), b.clone()], 0, 10)),
        Err(Ok(Error::InvalidGovernanceConfig))
    );
    // duplicate signers
    assert_eq!(
        client.try_enable_governance(&gov_config(&env, &[a.clone(), a.clone()], 1, 10)),
        Err(Ok(Error::InvalidGovernanceConfig))
    );
    // zero TTL
    assert_eq!(
        client.try_enable_governance(&gov_config(&env, &[a.clone(), b.clone()], 1, 0)),
        Err(Ok(Error::InvalidGovernanceConfig))
    );
}
