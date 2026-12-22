# [Contract] Event schema versioning, state migration, lifecycle index hardening, and fee math proofs (#412 #413 #414 #415)

## Summary

Hardens `vault-registry` against silent breakage during event evolution, protocol-upgrade migrations, emergency lifecycle actions, and financial arithmetic. Each issue is one commit, in order.

## Changes

### #412 Event schema versioning and golden fixtures

- Add `events.rs` as the single source of truth for every event topic (`TOPIC_*` constants), replacing inline `symbol_short!` literals at all publish sites.
- Add `EVENT_SCHEMA_VERSION = 1`.
- Add golden snapshot tests (`src/test/event_golden.rs`) that fail on any topic rename or schema-version change.
- Add `docs/contract-events.md`, which documents every topic, its emitter, and its payload.

### #413 Verifiable state migration

- Add `migration.rs` with an admin-only import window: `begin_migration`, `import_migrated_resource`, `finalize_migration` (irreversible), and `migration_state`.
- Imports validate schema version, revision, listed/state consistency, tag normalization, and id uniqueness. They rebuild catalog, creator, listed-count, and tag indexes.
- Add `export_state_digest_page`, a bounded, deterministic SHA-256 chain digest over canonical resource records, for source/destination comparison.
- Add `MigrationState` under `AuxKey` (`DataKey` is at the contract-spec variant limit). Add error codes 55–57.
- Add tests (`src/test/state_migration.rs`) for import-before-begin, lossless digest match, digest mismatch detection, finalize lock, and integrity rejection.
- Add `docs/contract-state-migration.md`.

### #414 Lifecycle index hardening

- Route all lifecycle state changes through one helper, `apply_lifecycle_transition` (renamed from `transition_state`). Listed-count deltas derive from the stored prior state, and same-state calls are no-ops for counters.
- Add an exhaustive `(from_state, operation)` matrix test (`src/test/lifecycle_matrix.rs`). It checks the transition table and that `ListedCount` and `CreatorListedCount` match the listed projection, including after repeated calls.
- Add `docs/contract-lifecycle-indexes.md`.

### #415 Fee, royalty and refund math proofs

- Extract pure, `no_std` formulas into `math.rs`: `fee_split`, `royalty_fee`, `remaining_refundable`. `preview_fee_split`, resale royalty capture, and `get_remaining_refundable` now delegate to it. Behavior is unchanged.
- Add `#[cfg(kani)]` proof harnesses for fee conservation (`fee + royalty + creator == gross`), royalty bounds, and refund bounds. Add boundary unit tests.
- Add `.github/workflows/contract-formal.yml`: a weekly and on-demand Kani run, `continue-on-error: true`, so it never blocks merges.
- Add `docs/contract-formal-verification.md`.

## Testing

Not yet built or run. Please run `cargo build` and `cargo test` in `contract/`, and `cargo kani -p vault-registry` for the proofs. Known unverified points:

- Import paths and API usage in new code (`xdr::ToXdr`, `symbol_short!` in `const`, `try_*` client return shapes).
- The `model-checking/kani-github-action` inputs in the new workflow.

## Known limitations

- #413 digest covers resources only, not payments, leases, or fee config. Public writes are not blocked during the import window.
- #414 audit found the existing index logic already consistent; the change is centralization plus tests.
- #415 branch coverage is not measured.
- #412 schema version is a constant, not exposed through an on-chain getter.

Closes #412
Closes #413
Closes #414
Closes #415
