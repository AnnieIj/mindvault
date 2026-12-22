// ─── Exhaustive lifecycle transition matrix (#414) ────────────────────────────
//
// Drives one resource into every lifecycle state, applies every lifecycle
// operation, and checks (a) the resulting state against the documented
// transition table and (b) that `ListedCount` and `CreatorListedCount` always
// equal the listed projection of the resource, including on repeated calls.

#[derive(Clone, Copy, Debug)]
enum LifecycleOp {
    SetListedTrue,
    SetListedFalse,
    Freeze,
    OpenDispute,
    ResolveToListed,
    ResolveToDelisted,
    ResolveToFrozen,
    EmergencyDelist,
    Reactivate,
    Tombstone,
}

const ALL_STATES: [ResourceState; 5] = [
    ResourceState::Listed,
    ResourceState::Delisted,
    ResourceState::Frozen,
    ResourceState::Disputed,
    ResourceState::Tombstoned,
];

const ALL_OPS: [LifecycleOp; 10] = [
    LifecycleOp::SetListedTrue,
    LifecycleOp::SetListedFalse,
    LifecycleOp::Freeze,
    LifecycleOp::OpenDispute,
    LifecycleOp::ResolveToListed,
    LifecycleOp::ResolveToDelisted,
    LifecycleOp::ResolveToFrozen,
    LifecycleOp::EmergencyDelist,
    LifecycleOp::Reactivate,
    LifecycleOp::Tombstone,
];

/// Documented transition table: the state a successful `op` leaves behind, or
/// `None` when the edge is invalid and must be rejected.
fn expected_next(from: ResourceState, op: LifecycleOp) -> Option<ResourceState> {
    use ResourceState::*;
    match (op, from) {
        (LifecycleOp::SetListedTrue, Listed) => Some(Listed),
        (LifecycleOp::SetListedTrue, Delisted) => Some(Listed),
        (LifecycleOp::SetListedFalse, Listed) => Some(Delisted),
        (LifecycleOp::SetListedFalse, Delisted) => Some(Delisted),
        (LifecycleOp::Freeze, Listed) | (LifecycleOp::Freeze, Delisted) => Some(Frozen),
        (LifecycleOp::OpenDispute, Listed)
        | (LifecycleOp::OpenDispute, Delisted)
        | (LifecycleOp::OpenDispute, Frozen) => Some(Disputed),
        (LifecycleOp::ResolveToListed, Disputed) => Some(Listed),
        (LifecycleOp::ResolveToDelisted, Disputed) => Some(Delisted),
        (LifecycleOp::ResolveToFrozen, Disputed) => Some(Frozen),
        (LifecycleOp::EmergencyDelist, Disputed) => Some(Delisted),
        (LifecycleOp::Reactivate, Frozen) | (LifecycleOp::Reactivate, Delisted) => Some(Listed),
        (LifecycleOp::Tombstone, s) if s != Tombstoned => Some(Tombstoned),
        _ => None,
    }
}

/// Bring the registered resource `id` into `target` using only public entrypoints.
fn drive_matrix_resource_to(
    client: &VaultRegistryClient,
    admin: &Address,
    id: &String,
    target: ResourceState,
) {
    match target {
        ResourceState::Listed => {}
        ResourceState::Delisted => client.set_listed(id, &false),
        ResourceState::Frozen => client.freeze_resource(id),
        ResourceState::Disputed => client.open_dispute(id, admin),
        ResourceState::Tombstoned => client.tombstone_resource(id, admin),
    }
}

/// Apply `op` through the `try_` client, returning whether it succeeded.
fn apply_matrix_op(
    env: &Env,
    client: &VaultRegistryClient,
    admin: &Address,
    id: &String,
    op: LifecycleOp,
) -> bool {
    let reason = String::from_str(env, "matrix");
    let res = match op {
        LifecycleOp::SetListedTrue => client.try_set_listed(id, &true),
        LifecycleOp::SetListedFalse => client.try_set_listed(id, &false),
        LifecycleOp::Freeze => client.try_freeze_resource(id),
        LifecycleOp::OpenDispute => client.try_open_dispute(id, admin),
        LifecycleOp::ResolveToListed => {
            client.try_resolve_dispute(id, admin, &ResourceState::Listed)
        }
        LifecycleOp::ResolveToDelisted => {
            client.try_resolve_dispute(id, admin, &ResourceState::Delisted)
        }
        LifecycleOp::ResolveToFrozen => {
            client.try_resolve_dispute(id, admin, &ResourceState::Frozen)
        }
        LifecycleOp::EmergencyDelist => client.try_emergency_delist(id, admin, &reason),
        LifecycleOp::Reactivate => client.try_reactivate_resource(id),
        LifecycleOp::Tombstone => client.try_tombstone_resource(id, admin),
    };
    res.is_ok()
}

#[test]
fn lifecycle_transition_matrix_is_exhaustive_and_count_safe() {
    for from in ALL_STATES {
        for op in ALL_OPS {
            let (env, creator, admin, client) = setup_with_admin();
            let id = String::from_str(&env, "matrix1");
            client.register(
                &creator,
                &id,
                &100i128,
                &String::from_str(&env, "ipfs://matrix"),
                &empty_tags(&env),
            );
            drive_matrix_resource_to(&client, &admin, &id, from);
            assert_eq!(client.get(&id).state, from, "setup failed for {from:?}");

            let ok = apply_matrix_op(&env, &client, &admin, &id, op);
            let after = client.get(&id).state;
            match expected_next(from, op) {
                Some(next) => {
                    assert!(ok, "{op:?} from {from:?} should succeed");
                    assert_eq!(after, next, "{op:?} from {from:?}");
                }
                None => {
                    assert!(!ok, "{op:?} from {from:?} should be rejected");
                    assert_eq!(after, from, "rejected {op:?} changed {from:?}");
                }
            }

            let listed = u32::from(after == ResourceState::Listed);
            assert_eq!(client.listed_count(), listed, "global count after {op:?}/{from:?}");
            assert_eq!(
                client.creator_listed_count(&creator),
                listed,
                "creator count after {op:?}/{from:?}"
            );

            // Repeating the same call must never move the counters again.
            let _ = apply_matrix_op(&env, &client, &admin, &id, op);
            assert_eq!(client.listed_count(), listed, "repeat {op:?}/{from:?}");
            assert_eq!(client.creator_listed_count(&creator), listed, "repeat {op:?}/{from:?}");
        }
    }
}
