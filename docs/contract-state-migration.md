# vault-registry verifiable state migration

Use this procedure if a breaking Soroban protocol or schema upgrade requires
deploying a new `vault-registry` instance. It moves every catalog record to the
new contract and proves, with digests, that no data was lost.

## Entrypoints (admin-only, except the digest)

| Entrypoint                                  | Purpose                                                          |
| ------------------------------------------- | ---------------------------------------------------------------- |
| `begin_migration(admin)`                    | Opens the import window. Idempotent while open.                  |
| `import_migrated_resource(admin, resource)` | Imports one full `Resource` record.                              |
| `finalize_migration(admin)`                 | Permanently closes the import window. Irreversible.              |
| `migration_state()`                         | Returns `Importing`, `Finalized`, or `None`.                     |
| `export_state_digest_page(start_id, limit)` | Returns `(digest, next_start_id)` for a catalog page. Read-only. |

## Procedure

1. Deploy the new `vault-registry` instance and set its admin.
2. On the destination, call `begin_migration`.
3. On the source, read the catalog in order with `list_page`. For each resource
   call `get`, then call `import_migrated_resource` on the destination.
   **Import in source catalog order.** Destination catalog indexes then match
   the source, and page digests line up.
4. Verify. For each page, call `export_state_digest_page(start, limit)` on both
   contracts with the same `start` and `limit`, and compare the digests. Follow
   `next_start_id` until it is `None`. Any mismatch identifies the page to
   investigate.
5. Call `finalize_migration` on the destination. After this, every import is
   refused with `MigrationFinalized`, and the window cannot be reopened.

## What is checked on import

- `schema_version` equals the current `RESOURCE_SCHEMA_VERSION`.
- `version` is at least 1.
- `listed` agrees with `state`.
- Price, metadata pointer, and tags pass the same validation as `register`, and
  tags are already normalized.
- The id is not reserved and is not already registered.

Failures return `MigrationIntegrityFailed`, `ReservedId`, or
`AlreadyRegistered`.

## What the digest covers

Each leaf is `SHA-256(xdr(Resource))`. A page digest chains the leaves:
`acc = SHA-256(acc || leaf)`, seeded with
`SHA-256("mindvault-state-digest-v1" || start || end)`. The `start` and `end`
values are catalog indexes.

**Not covered yet:** payment receipts, refunds, leases, creator terms, and fee
configuration are not in the digest. Verify those separately before finalizing.

## Limits

- Public writes are not blocked during the import window. Run the migration
  before opening the new contract to users.
- Source and destination must be queried at the same ledger state, or the
  source must be frozen during verification.
