# vault-registry contract events

This document lists every event emitted by the `vault-registry` Soroban contract
(`contract/contracts/vault-registry/src/`). It is the reference for indexers and
for the TypeScript event decoder in `server/src/workers/eventListener.ts`.

- **Schema version:** `EVENT_SCHEMA_VERSION = 1` (`src/events.rs`).
- **Topic source of truth:** every topic is a `TOPIC_*` constant in
  `src/events.rs`. The golden test `src/test/event_golden.rs` pins each topic
  string and the schema version.
- **Changing an event:** renaming a topic, removing a topic, or changing a
  payload's fields or field order requires bumping `EVENT_SCHEMA_VERSION`,
  updating the golden snapshot, and updating this document. Adding a new topic
  requires only this document and the golden snapshot.

Topics are written as `(topic_1, topic_2, ...)`. Where the second topic is an
`Address` or `String` resource id, it is shown as `<id>`. Payloads marked
"struct" are `#[contracttype]` structs; their fields are listed in declaration
order.

## Resource lifecycle and metadata

| Topic       | Topics                                 | Emitted by                                        | Payload                                                  |
| ----------- | -------------------------------------- | ------------------------------------------------- | -------------------------------------------------------- |
| `register`  | `(register, <id>)`                     | `register`                                        | `RegisterEvent` struct                                   |
| `regmemo`   | `(regmemo, <id>)`                      | `register` (memo hash)                            | memo value                                               |
| `setprice`  | `(setprice,)`                          | `set_price`, `set_price_many`                     | `PriceUpdated { id, old_price, new_price }`              |
| `updmeta`   | `(updmeta, <id>)`                      | `update_metadata`, `set_metadata_pointers`        | `MetadataUpdateEvent { id, old_metadata, new_metadata }` |
| `setptrs`   | `(setptrs, <id>)`                      | `set_metadata_pointers`                           | pointer record                                           |
| `freeze`    | `(freeze, <id>)`                       | `freeze_metadata`                                 | `()`                                                     |
| `setlisted` | `(setlisted, <id>)`                    | `set_listed`                                      | `(old_listed: bool, new_listed: bool)`                   |
| `emdelist`  | `(emdelist, <id>)`                     | `emergency_delist`                                | `EmergencyDelistEvent { id, admin, reason }`             |
| `reactive`  | `(reactive, <id>)`                     | `reactivate_resource`                             | `()`                                                     |
| `setterms`  | `(setterms, <creator or new creator>)` | `set_terms_hash`, `transfer_ownership_with_terms` | terms hash                                               |
| `setregt`   | `(setregt,)`                           | `set_registry_terms_hash`                         | terms hash                                               |
| `setroyal`  | `(setroyal, <id>)`                     | `set_royalty_recipient`                           | `(old_recipient, recipient)`                             |
| `setroyoff` | `(setroyoff, <id>)`                    | `set_royalties_disabled`                          | `(old: bool, disabled: bool)`                            |
| `setresroy` | `(setresroy, <id>)`                    | resale royalty config                             | `ResaleRoyaltyUpdated` struct                            |
| `resaleroy` | `(resaleroy, <id>)`                    | ownership transfer (royalty capture)              | `ResaleRoyaltyCaptured` struct                           |
| `ttlext`    | `(ttlext, <id>)`                       | `extend_resource_ttl`                             | `()`                                                     |

## Ownership transfer

| Topic       | Topics              | Emitted by                                                               | Payload                               |
| ----------- | ------------------- | ------------------------------------------------------------------------ | ------------------------------------- |
| `propose`   | `(propose, <id>)`   | `propose_transfer`                                                       | `(current_creator, proposed_creator)` |
| `cancel`    | `(cancel, <id>)`    | `cancel_transfer`                                                        | creator                               |
| `transfer`  | `(transfer, <id>)`  | `transfer_ownership`, `accept_transfer`, `transfer_ownership_with_terms` | `(previous_owner, new_owner)`         |
| `txfrterms` | `(txfrterms, <id>)` | `transfer_ownership_with_terms`                                          | `TransferWithTermsEvent` struct       |

## Verification and attestations

| Topic       | Topics                       | Emitted by                          | Payload                                        |
| ----------- | ---------------------------- | ----------------------------------- | ---------------------------------------------- |
| `verify`    | `(verify, <id>)`             | `set_verification_status`           | `(old_status, status, attestation_hash)`       |
| `attrevk`   | `(attrevk, <id>)`            | `revoke_attestation`                | `(verifier, reason)`                           |
| `addverif`  | `(addverif, <verifier>)`     | `add_verifier_internal`             | `RoleChange { admin, target, granted: true }`  |
| `rmverif`   | `(rmverif, <verifier>)`      | `remove_verifier_internal`          | `RoleChange { admin, target, granted: false }` |
| `verrot`    | `(verrot, <old verifier>)`   | `rotate_verifier`, `reset_verifier` | `VerifierRotation` struct                      |
| `anchor`    | `(anchor, <id>)`             | `write_anchor`                      | anchor status                                  |
| `anchrfail` | `(anchrfail, <id>)`          | `emit_anchor_failure`               | failure record                                 |
| `anchrxhst` | `(anchrxhst, <id>, <buyer>)` | `attempt_anchor_purchase_receipt`   | attempt count                                  |

## Moderation

| Topic     | Topics                  | Emitted by             | Payload                                    |
| --------- | ----------------------- | ---------------------- | ------------------------------------------ |
| `flag`    | `(flag, <id>)`          | `flag_resource`        | `FlagEvent { id, moderator, reason, ... }` |
| `unflag`  | `(unflag, <id>)`        | `unflag_resource`      | `<id>`                                     |
| `flagrsn` | `(flagrsn, <id>)`       | `set_flag_reason_hash` | `(moderator, reason_hash)`                 |
| `addmod`  | `(addmod, <moderator>)` | `add_moderator`        | `RoleChange { granted: true }`             |
| `rmmod`   | `(rmmod, <moderator>)`  | `remove_moderator`     | `RoleChange { granted: false }`            |

## Payments, receipts and refunds

| Topic       | Topics                    | Emitted by          | Payload                         |
| ----------- | ------------------------- | ------------------- | ------------------------------- |
| `payment`   | `(payment, <receipt_id>)` | `write_payment`     | receipt                         |
| `settle`    | `(settle, <receipt_id>)`  | `settle_payment`    | receipt                         |
| `refund`    | `(refund, <refund_id>)`   | `record_refund`     | refund record                   |
| `refwin`    | `(refwin, <admin>)`       | `set_refund_window` | `(old_window, new_window)`      |
| `addsettlr` | `(addsettlr, <settler>)`  | `add_settler`       | `RoleChange { granted: true }`  |
| `rmsettlr`  | `(rmsettlr, <settler>)`   | `remove_settler`    | `RoleChange { granted: false }` |

## Leases

| Topic       | Topics              | Emitted by     | Payload      |
| ----------- | ------------------- | -------------- | ------------ |
| `lease`     | `(lease, <id>)`     | `write_lease`  | lease record |
| `leasernw`  | `(leasernw, <id>)`  | `renew_lease`  | lease record |
| `leasesetl` | `(leasesetl, <id>)` | `settle_lease` | lease record |
| `leaserevk` | `(leaserevk, <id>)` | `revoke_lease` | lease record |

## Admin roles and pause controls

Admin-role events use the `RoleRotation { actor, previous, replacement }`
struct from `src/role_events.rs`.

| Topic         | Topics                   | Emitted by                                   | Payload                |
| ------------- | ------------------------ | -------------------------------------------- | ---------------------- |
| `setadmin`    | `(setadmin,)`            | `nominate_new_admin`, `bootstrap_dual_admin` | `RoleRotation`         |
| `nomadmin`    | `(nomadmin,)`            | `nominate_new_admin`                         | `RoleRotation`         |
| `accadmin`    | `(accadmin,)`            | `accept_admin`                               | `RoleRotation`         |
| `nomcancel`   | `(nomcancel,)`           | `cancel` (admin nomination)                  | pending nomination     |
| `setrecov`    | `(setrecov,)`            | `bootstrap_dual_admin`, `set_recovery_admin` | `RoleRotation`         |
| `recover`     | `(recover,)`             | `recover_admin`                              | `RoleRotation`         |
| `pause`       | `(pause, <admin>)`       | `set_paused`                                 | `(paused, admin)`      |
| `pause_until` | `(pause_until, <admin>)` | `set_paused_until`                           | `(pause_until, admin)` |
| `paypause`    | `(paypause, <admin>)`    | `set_payments_paused`                        | `(paused, admin)`      |
| `netinit`     | `(netinit,)`             | `initialize_network`                         | network id             |

## Fees and index maintenance

| Topic      | Topics                   | Emitted by                            | Payload                                       |
| ---------- | ------------------------ | ------------------------------------- | --------------------------------------------- |
| `setfee`   | `(setfee,)`              | `set_fee_config`, `set_fee_recipient` | `FeeConfigUpdated { old_config, new_config }` |
| `setdest`  | `(setdest,)`             | `set_fee_destination`                 | `FeeDestinationUpdated` struct                |
| `reindex`  | `(reindex, <old_count>)` | `repair_index`, `repair_index_chunk`  | new length or end cursor                      |
| `retagidx` | `(retagidx,)`            | `repair_tag_index`                    | length                                        |

## Migration

| Topic      | Topics           | Emitted by                 | Payload                |
| ---------- | ---------------- | -------------------------- | ---------------------- |
| `migbegin` | `(migbegin,)`    | `begin_migration`          | admin                  |
| `migimp`   | `(migimp, <id>)` | `import_migrated_resource` | source `version` (u32) |
| `migfin`   | `(migfin,)`      | `finalize_migration`       | admin                  |

See `docs/contract-state-migration.md` for the migration procedure.

## Notes for indexers

- Some topics are shared across lifecycle paths (for example `transfer` and
  `setterms`). Decoders must use the payload shape of the specific call, which
  the `Emitted by` column identifies.
- `TOPIC_*` constants are the only place topic strings are defined. Do not
  inline `symbol_short!` literals at new call sites.
