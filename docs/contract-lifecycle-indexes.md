# vault-registry lifecycle transitions and index deltas

Every lifecycle state change in `vault-registry` goes through one helper,
`apply_lifecycle_transition` (`contract/contracts/vault-registry/src/lib.rs`).
It persists the new state, keeps the `listed` projection in step, and adjusts
`ListedCount` and `CreatorListedCount`. The deltas come from the **stored prior
state**, not from the caller's intent, so repeated or same-state calls cannot
double-decrement a counter.

## Transition table

| Operation                       | Allowed from                                        | Result                            | Listed-count delta |
| ------------------------------- | --------------------------------------------------- | --------------------------------- | ------------------ |
| `set_listed(true)`              | `Listed` (no-op), `Delisted`                        | `Listed`                          | +1 from `Delisted` |
| `set_listed(false)` / `delist`  | `Listed`, `Delisted` (no-op)                        | `Delisted`                        | -1 from `Listed`   |
| `freeze_resource`               | `Listed`, `Delisted`                                | `Frozen`                          | -1 from `Listed`   |
| `open_dispute` (admin)          | `Listed`, `Delisted`, `Frozen`                      | `Disputed`                        | -1 from `Listed`   |
| `resolve_dispute` (admin)       | `Disputed`                                          | `Listed`, `Delisted`, or `Frozen` | +1 to `Listed`     |
| `emergency_delist` (admin)      | `Disputed`                                          | `Delisted`                        | none               |
| `reactivate_resource` (creator) | `Frozen`, `Delisted`, with no active moderator flag | `Listed`                          | +1                 |
| `tombstone_resource` (admin)    | any except `Tombstoned`                             | `Tombstoned`                      | -1 from `Listed`   |

Any other edge returns `InvalidLifecycleTransition`, and the resource is left
unchanged.

## Index maintenance on tombstone

`tombstone_resource` also removes the resource from the tag index and from the
creator's catalog list, and decrements `CreatorCount`. These steps run before
`apply_lifecycle_transition`, and Soroban reverts the whole call on error, so
the indexes cannot be left half-updated.

## Verification

`src/test/lifecycle_matrix.rs` runs every `(from_state, operation)` pair. It
checks the outcome against the table above and checks that `listed_count` and
`creator_listed_count` equal the listed projection after the call and after a
repeat of the same call.
