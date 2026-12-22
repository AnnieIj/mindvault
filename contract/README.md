# MindVault Contracts (Soroban)

Soroban smart contracts for MindVault. Today there is one:

## `vault-registry`

An on-chain registry of vault resources. It is the transparent source of truth
for **what** exists in the vault, **who** owns it, and **what it costs** —
anyone can read it directly from the chain without trusting the MindVault API.

Payments themselves do **not** run through this contract. They continue to flow
through x402 and the USDC Stellar Asset Contract (see the root README). The
registry complements that: the server settles payment via x402, and records /
reads the canonical resource entry here.

### Resource type

| Function                                                               | Auth                  | Args                                                                                                                                                                                                                                                                   | Returns                   | Description                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| `register(creator, id, price, metadata, tags)`                         | `creator`             | `creator: Address` — the resource owner; `id: String` — unique cuid2 (1–24 bytes); `price: i128` — USDC base units, 7 decimals (`> 0`, `<= MAX_PRICE`); `metadata: String` — pointer (max 512 bytes, non-empty, supported prefix); `tags: Vec<String>` — discovery labels (0–8 items) | `Result<(), Error>`       | Register a new resource. Resources are listed by default.                                                                                                                                                                                         |
| `register_with_hash(creator, id, price, metadata, tags, content_hash)` | `creator`             | `creator: Address`; `id: String`; `price: i128`; `metadata: String`; `tags: Vec<String>`; `content_hash: Option<String>` — optional content hash (max 128 bytes)                                                                                                       | `Result<(), Error>`       | Register a new resource with an optional immutable content hash. A direct `sha256:` or `sha-256:` metadata pointer is immutable even when `content_hash` is `None`.                                                                                 |
| `register_with_memo(creator, id, price, metadata, tags, content_hash, memo_hash)` | `creator`             | `creator: Address`; `id: String`; `price: i128`; `metadata: String`; `tags: Vec<String>`; `content_hash: Option<String>`; `memo_hash: Option<BytesN<32>>`                                                                                                              | `Result<(), Error>`       | Register a new resource with an optional content hash and an optional 32-byte memo hash (for example the `MEMO_HASH` of the announcing transaction). The memo hash is written once and has no setter; read it with `get_memo_hash`. Emits `register`, then `regmemo` when a memo hash was given. |
| `register_batch(creator, items)`                                       | `creator`             | `creator: Address`; `items: Vec<BatchRegisterItem>`; max 10 items, each `{ id, price, metadata, tags, content_hash }`                                                                                                                                                  | `Result<BatchRegisterResult, Error>` | Register up to 10 resources in one transaction under one creator. Errors `BatchTooLarge` above the cap; otherwise continues past per-item failures and reports the `succeeded` ids and the `failed` `(index, error_code)` pairs.                  |
| `set_price(id, new_price)`                                             | `creator`             | `id: String`; `new_price: i128` — USDC base units, 7 decimals (`> 0`, `<= MAX_PRICE`)                                                                                                                                                                                                 | `Result<(), Error>`       | Update the resource price.                                                                                                                                                                                                                        |     |
| `set_price_many(creator, updates)`                                     | `creator`             | `creator: Address`; `updates: Vec<BatchPriceUpdate>` — max 10 owned resources                                                                                                                                                                                          | `Result<(), Error>`       | Atomically update multiple prices after one creator authorization. Invalid input leaves all prices unchanged. Emits `setprice` for each changed resource.                                                                                       |
| `update_metadata(id, metadata)`                                        | `creator`             | `id: String`; `metadata: String` — new pointer (max 512 bytes, non-empty, supported prefix)                                                                                                                                                                            | `Result<(), Error>`       | Update the metadata pointer.                                                                                                                                                                                                                      |
| `set_tags(id, tags)`                                                   | `creator`             | `id: String`; `tags: Vec<String>` — replacement discovery labels (0–8 unique normalized items)                                                                                                                                                                         | `Result<(), Error>`       | Replace a resource's discovery tags. Does not touch `metadata`.                                                                                                                                                                                   |
| `transfer_ownership(id, new_creator)`                                  | `creator`             | `id: String`; `new_creator: Address`                                                                                                                                                                                                                                   | `Result<(), Error>`       | Immediately transfer resource ownership. Clears any pending proposed transfer.                                                                                                                                                                    |
| `propose_transfer(id, new_creator)`                                    | `creator`             | `id: String`; `new_creator: Address`                                                                                                                                                                                                                                   | `Result<(), Error>`       | Propose a transfer that `new_creator` must accept.                                                                                                                                                                                                |
| `accept_transfer(id)`                                                  | pending owner         | `id: String`                                                                                                                                                                                                                                                           | `Result<(), Error>`       | Accept a proposed transfer. Only the pending owner may call this.                                                                                                                                                                                 |
| `cancel_transfer(id)`                                                  | `creator`             | `id: String`                                                                                                                                                                                                                                                           | `Result<(), Error>`       | Cancel a proposed transfer.                                                                                                                                                                                                                       |
| `set_listed(id, listed)`                                               | `creator`             | `id: String`; `listed: bool`                                                                                                                                                                                                                                           | `Result<(), Error>`       | Set the listing state (`true` = listed, `false` = delisted).                                                                                                                                                                                      |
| `delist(id)`                                                           | `creator`             | `id: String`                                                                                                                                                                                                                                                           | `Result<(), Error>`       | Convenience; equivalent to `set_listed(id, false)`.                                                                                                                                                                                               |
| `list(start, limit)`                                                   | —                     | `start: u32` — 0‑based index; `limit: u32` — page size (capped at `LIST_PAGE_CAP` = 20)                                                                                                                                                                                | `Vec<Resource>`           | Paginated resource list in insertion order (body only; prefer `list_page` for cursors).                                                                                                                                                           |
| `list_page(cursor, limit)`                                             | —                     | `cursor: u32` — 0‑based catalog index; `limit: u32` — page size (capped at `LIST_PAGE_CAP` = 20)                                                                                                                                                                       | `CatalogPage`             | Paginated page with `items` + `next_cursor` (`None` = end-of-list).                                                                                                                                                                               |
| `list_listed(start, limit)`                                            | —                     | `start: u32`; `limit: u32` (capped at `LIST_PAGE_CAP` = 20)                                                                                                                                                                                                            | `Vec<Resource>`           | Paginated list of **listed-only** resources. Delisted resources are skipped; relisted resources reappear.                                                                                                                                         |
| `list_by_creator(creator, start, limit)`                               | —                     | `creator: Address`; `start: u32`; `limit: u32` (capped at `LIST_PAGE_CAP` = 20)                                                                                                                                                                                        | `Vec<Resource>`           | Paginated list of resources currently owned by `creator`.                                                                                                                                                                                         |
| `list(start, limit)`                                                   | —                     | `start: u32` — 0‑based index; `limit: u32` — page size (capped at 20)                                                                                                                                                                                                  | `Vec<Resource>`           | Paginated resource list in insertion order (body only; prefer `list_page` for cursors).                                                                                                                                                           |
| `list_page(cursor, limit)`                                             | —                     | `cursor: u32` — 0‑based catalog index; `limit: u32` — page size (capped at 20)                                                                                                                                                                                         | `CatalogPage`             | Paginated page with `items` + `next_cursor` (`None` = end-of-list).                                                                                                                                                                               |
| `list_listed(start, limit)`                                            | —                     | `start: u32`; `limit: u32` (capped at 20)                                                                                                                                                                                                                              | `Vec<Resource>`           | Paginated list of **listed-only** resources. Delisted resources are skipped; relisted resources reappear.                                                                                                                                         |
| `list_by_creator(creator, start, limit)`                               | —                     | `creator: Address`; `start: u32`; `limit: u32` (capped at 20)                                                                                                                                                                                                          | `Vec<Resource>`           | Paginated list of resources currently owned by `creator`.                                                                                                                                                                                         |
| `list_by_tag(tag, start, limit)`                                       | —                     | `tag: String` — matched case-insensitively; `start: u32`; `limit: u32` (capped at 20)                                                                                                                                                                                  | `Vec<Resource>`           | Paginated list of resources carrying `tag`, in index insertion order. Tag matching is case-insensitive.                                                                                                                                           |
| `top_tags(limit)`                                                      | —                     | `limit: u32` — capped at `TOP_TAGS_CAP` (20)                                                                                                                                                                                                                           | `Vec<TagPopularity>`      | Return tags ordered by descending successful-registration count, then lexicographically for ties. Counters saturate at `u32::MAX`; tag changes and tombstones do not change historical counts.                                                    |
| `get(id)`                                                              | —                     | `id: String`                                                                                                                                                                                                                                                           | `Result<Resource, Error>` | Read a single resource. Errors `NotFound` if absent.                                                                                                                                                                                              |
| `get_resource_state(id)`                                               | —                     | `id: String`                                                                                                                                                                                                                                                           | `Result<ResourceState, Error>` | Read the current lifecycle state of a resource. Errors `NotFound` if absent.                                                                                                                                                                            |
| `exists(id)`                                                           | —                     | `id: String`                                                                                                                                                                                                                                                           | `bool`                    | Whether a resource is registered.                                                                                                                                                                                                                 |
| `exists_many(ids)`                                                     | —                     | `ids: Vec<String>`                                                                                                                                                                                                                                                     | `Result<Vec<bool>, Error>` | Batch existence check. Returns a `Vec<bool>` parallel to `ids`: `result[i]` is `true` iff `ids[i]` is registered. Invalid-format IDs are treated as absent (`false`). Capped at `MAX_BATCH_READ` (20) IDs; larger batches fail with `BatchTooLarge` before any storage read. Useful for server-side bulk validation before publishing or reconciliation. |
| `get_owner(id)`                                                        | —                     | `id: String`                                                                                                                                                                                                                                                           | `Result<Address, Error>`  | Fetch the current owner of a resource. Errors `NotFound` if absent.                                                                                                                                                                               |
| `count()`                                                              | —                     | —                                                                                                                                                                                                                                                                      | `u32`                     | Total resources successfully registered (monotonic; never decremented).                                                                                                                                                                           |
| `listed_count()`                                                       | —                     | —                                                                                                                                                                                                                                                                      | `u32`                     | Total number of resources currently in the Listed state.                                                                                                                                                                                          |
| `creator_resource_count(creator)`                                      | —                     | `creator: Address`                                                                                                                                                                                                                                                     | `u32`                     | Resources currently owned by `creator` (moves with ownership transfer, unlike `count()`).                                                                                                                                                         |
| `creator_listed_count(creator)`                                        | —                     | `creator: Address`                                                                                                                                                                                                                                                     | `u32`                     | Number of resources owned by `creator` that are currently `Listed`. Follows every listed-state transition and moves with `transfer_ownership`/`accept_transfer`; the per-creator counterpart of `listed_count`.                                   |
| `registry_info()`                                                      | —                     | —                                                                                                                                                                                                                                                                      | `RegistryInfo`            | Discover this registry's name, version, resource schema version, and network in one read-only call. Always succeeds.                                                                                                                              |
| `admin()`                                                              | —                     | —                                                                                                                                                                                                                                                                      | `Option<Address>`         | Current contract admin address (`None` before any admin is set).                                                                                                                                                                                  |
| `pending_admin()`                                                      | —                     | —                                                                                                                                                                                                                                                                      | `Option<Address>`         | Pending nominated contract admin address.                                                                                                                                                                                                         |
| `pending_admin_expiry()`                                               | —                     | —                                                                                                                                                                                                                                                                      | `Option<u32>`             | Ledger sequence at which the pending admin nomination expires.                                                                                                                                                                                     |
| `nominate_new_admin(new_admin)`                                        | `admin` / `new_admin` | `new_admin: Address`                                                                                                                                                                                                                                                   | `Result<(), Error>`       | Nominate a new contract admin. If no admin is set yet, this call bootstraps the initial admin directly (no accept step).                                                                                                                          |
| `accept_admin(new_admin)`                                              | `pending_admin`       | `new_admin: Address`                                                                                                                                                                                                                                                   | `Result<(), Error>`       | Accept a pending admin nomination and become contract admin.                                                                                                                                                                                      |
| `set_terms_hash(creator, terms_hash)`                                  | `creator`             | `creator: Address`; `terms_hash: String` — max 64 bytes                                                                                                                                                                                                                | `Result<(), Error>`       | Store a hash of accepted marketplace terms for the creator.                                                                                                                                                                                       |
| `get_terms_hash(creator)`                                              | —                     | `creator: Address`                                                                                                                                                                                                                                                     | `Result<String, Error>`   | Fetch a creator's marketplace terms hash. Falls back to the registry-wide terms if no creator-specific entry exists. Errors `NotFound` if neither is set.                                                                                         |
| `set_registry_terms_hash(terms_hash)`                                  | `admin`               | `terms_hash: String` — max 64 bytes                                                                                                                                                                                                                                    | `Result<(), Error>`       | Store the vault's canonical listing terms hash. Used as fallback by `get_terms_hash` when a creator has not set their own terms.                                                                                                                   |

```rust
pub struct Resource {
    pub id: String,        // unique resource ID (1-24 lowercase letters/digits), matches server resource ID
    pub creator: Address,  // current owner's Stellar address
    pub price: i128,       // price in USDC base units (7 decimals)
    pub metadata: String,  // pointer (supported URI or content-hash form), max 512 bytes, non-empty
    pub listed: bool,      // compatibility projection: true exactly when state is Listed
    pub state: ResourceState, // explicit lifecycle state
    pub tags: Vec<String>, // discovery labels (0-8 items, max 32 bytes each)
    pub verified: VerificationStatus, // on-chain mirror of off-chain verification, settable only by a verifier
    pub frozen: bool,      // once true, update_metadata is permanently rejected
    pub metadata_frozen_at: Option<u32>, // ledger sequence when metadata was frozen, None before freeze_metadata
    pub created_at: u32,   // ledger sequence when the resource was first registered (immutable)
    pub updated_at: u32,   // ledger sequence of the last write (register or any mutation)
    pub dispute_flag: DisputeFlag, // NoFlag = no dispute; Flagged(reason) = active moderator flag
    pub schema_version: u32, // on-chain Resource schema version (RESOURCE_SCHEMA_VERSION = 6)
    pub version: u32,      // monotonically increasing version counter incremented on each mutation
    pub content_hash: Option<String>, // optional immutable content hash set at registration
}

pub enum VerificationStatus {
    Pending,
    Verified,
    Rejected,
}

pub enum ResourceState {
    Listed,
    Delisted,
    Frozen,
    Disputed,
    Tombstoned,
}

/// Optional dispute flag stored on a resource. Uses an enum rather than
/// `Option<FlagReason>` to satisfy Soroban's `contracttype` encoding requirements.
pub enum DisputeFlag {
    NoFlag,              // no active dispute flag
    Flagged(FlagReason), // actively flagged with a reason code
}

pub enum FlagReason {
    Spam      = 0,
    Copyright = 1,
    Malicious = 2,
    Other     = 3,
}
}
```

Supported metadata pointer prefixes are `ipfs://`, `ar://`, `https://`, `http://`,
and content-hash forms such as `sha256:`, `sha-256:`, or `0x`.

### Bounded text validation

The contract applies one shared byte-length validator to resource IDs, metadata
pointers, tags, and creator terms hashes. This keeps exact-limit acceptance and
over-limit errors consistent as new text fields are added. The public limits and
error codes are unchanged: IDs are 1–24 bytes, metadata is 1–512 bytes, tags
are 1–32 bytes (up to 8 tags), and terms hashes are at most 64 bytes.

### Catalog page (cursor primitive)

```rust
pub struct CatalogPage {
    pub items: Vec<Resource>,     // this page of resources (insertion order)
    pub next_cursor: Option<u32>, // next catalog index for `list`/`list_page`, or None at end-of-list
}

pub struct TagPopularity {
    pub tag: String,
    pub count: u32,
}
```

Clients should paginate by passing `next_cursor` back as `cursor`/`start` instead of
recomputing offsets from `items.len()`. `list(start, limit)` remains available and
returns only the `items` body for existing callers.

The per-creator and per-tag listings are backed by index vectors that can lose
entries between pages (tombstone, ownership transfer), so their paged variants
use an id-based cursor instead of a position:

```rust
pub enum IdCursor {
    Start,                     // first page
    After(u32, String, u32),   // resume after (position, last_id, created_at) of the last resource returned
    End,                       // end-of-list (returned; passing it back yields an empty page)
}

pub struct IdPage {
    pub items: Vec<Resource>,
    pub next_cursor: IdCursor,
}
```

See [Stable cursors for filtered listings](#stable-cursors-for-filtered-listings).

### Tag popularity

`top_tags(limit)` returns `TagPopularity` entries sorted by descending
successful-registration count, with lexicographic tag order for ties. Tags are
normalized to the same lowercase, trimmed form used by the tag index. The
contract keeps a per-tag `u32` counter and a bounded top-N materialized view;
the response is capped at `TOP_TAGS_CAP` (20), and a zero limit returns an empty
list. Each counter saturates at `u32::MAX`.

Counts represent successful registrations carrying the tag at registration time.
`set_tags` and tombstoning do not rewrite this historical signal, and a failed
registration never changes it. Resources already stored when this feature is
installed are not backfilled, because their original registration-time tags
cannot be reconstructed after `set_tags`; the counters cover registrations
processed after introduction. The derived stats index is not part of the
`Resource` schema, so `RESOURCE_SCHEMA_VERSION` does not change for this feature.

### Fee / royalty configuration

```rust
pub struct FeeConfig {
    pub platform_fee_bps: u32,        // platform cut (0–MAX_FEE_BPS = 5 000 bp)
    pub royalty_bps: u32,             // creator royalty (0–MAX_FEE_BPS = 5 000 bp)
    pub fee_recipient: Option<Address>, // where the remaining platform fee is routed
}

pub enum FeeDestination {
    None,
    Burn,
    Charity(Address),
}

pub struct FeeDestinationConfig {
    pub bps: u32,                     // share of the platform fee (0–10 000 bp)
    pub destination: FeeDestination,
}
```

The registry stores a single `FeeConfig` at registry scope (not per-resource).
The optional fee-destination policy is stored separately under
`DataKey::FeeDestination`, so existing `FeeConfig` values and callers remain
compatible. `bps` is a percentage of the already-computed platform fee, not of
the gross resource price. `None` with zero bps disables the route; `Burn` and
`Charity(address)` require a positive share. A partial route requires a
remaining `fee_recipient`; a 100% route may leave it unset. An active route also
requires a non-zero `platform_fee_bps`.

Settlement uses integer floor rounding:

```
platform_amount = floor(price * platform_fee_bps / 10_000)
destination_amount = floor(platform_amount * fee_destination_bps / 10_000)
fee_recipient_amount = platform_amount - destination_amount
```

`set_fee_destination` is admin-only and emits `setdest` with the old policy,
new policy, and ledger sequence. This event proves the authorized routing
configuration; because the registry is non-custodial, it does not itself move,
burn, or verify USDC. Off-chain settlement must apply the policy and publish
its transaction evidence separately.
`set_fee_config` enforces:

- `platform_fee_bps ≤ MAX_FEE_BPS` (else `FeeBpsTooHigh`)
- `royalty_bps ≤ MAX_FEE_BPS` (else `FeeBpsTooHigh`)
- `platform_fee_bps + royalty_bps ≤ MAX_FEE_BPS` (else `TotalFeeTooHigh`)

`validate_price` (called on every `register`, `register_with_hash`, `register_with_memo`, `register_batch` item, `set_price`, and `set_price_many` item) enforces the explicit reserve-price / minimum-royalty floor:

- `price >= minimum_price_floor` where `minimum_price_floor = platform_fee_bps + royalty_bps + 1` (equivalently `price > platform_fee_bps + royalty_bps`, which also enforces `price > royalty_bps`), else `InvalidPrice`
- When no `FeeConfig` is stored (or both rates are `0`), the floor defaults to `1` USDC base unit.

This two-layer invariant — a fee ceiling in `set_fee_config` and a semantic reserve-price / minimum-royalty floor in `validate_price` — prevents tiny prices from generating negative or zero-remainder splits and guarantees the creator always receives a **positive** remainder of at least `MIN_CREATOR_SHARE_BPS` (50 %) on every sale.
The contract does **not** collect fees itself — it stores the agreed split so
off-chain settlement (x402 facilitator, future settlement contracts) can read
and apply it.

See [`docs/adr-fee-config.md`](../docs/adr-fee-config.md) for the full design rationale.

### Methods

| Function                                                                     | Auth                                                     | Args                                                                                                                                                                                                                                                 | Returns                                | Description                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| `register(creator, id, price, metadata, tags)`                               | `creator`                                                | `creator: Address`; `id: String` — unique cuid2 (1-24 lowercase letters/digits); `price: i128` — USDC base units (7 decimals), `0 < price <= MAX_PRICE`; `metadata: String` — non-empty pointer (max 512 bytes); `tags: Vec<String>` — max 8 tags, each max 32 bytes | `Result<(), Error>`                    | Register a new resource. Resources are listed by default and start `Pending` verification; metadata starts unfrozen unless the pointer is a direct `sha256:` or `sha-256:` digest. Reserved IDs (`admin`, `null`, `registry`, `api`, `index`, `root`, `system`, case-insensitive) are rejected. |
| `register_with_hash(creator, id, price, metadata, tags, content_hash)`       | `creator`                                                | `creator: Address`; `id: String`; `price: i128`; `metadata: String`; `tags: Vec<String>`; `content_hash: Option<String>` — max 128 bytes                                                                                                             | `Result<(), Error>`                    | Register a new resource with an optional immutable content hash. A direct `sha256:` or `sha-256:` metadata pointer is immutable even when `content_hash` is `None`.                                                                                                                                     |
| `register_with_memo(creator, id, price, metadata, tags, content_hash, memo_hash)` | `creator`                                                | `creator: Address`; `id: String`; `price: i128`; `metadata: String`; `tags: Vec<String>`; `content_hash: Option<String>`; `memo_hash: Option<BytesN<32>>`                                                                                            | `Result<(), Error>`                    | Register a new resource with an optional content hash and an optional 32-byte memo hash (for example the `MEMO_HASH` of the announcing transaction). The memo hash is written once and has no setter; read it with `get_memo_hash`. Emits `register`, then `regmemo` when a memo hash was given.         |
| `register_with_permit(relayer, creator, creator_public_key, id, price, metadata, tags, nonce, deadline, signature)` | `relayer` + creator's Ed25519 signature | `relayer: Address` (submits and pays); `creator: Address`; `creator_public_key: BytesN<32>` — must be the key behind `creator`; `nonce: u64`; `deadline: u64` (ledger timestamp); `signature: BytesN<64>` | `Result<(), Error>` | Register a resource that the creator authorised off-chain. The signed preimage is `REGISTER_PERMIT` ‖ network id ‖ contract address ‖ creator key ‖ `nonce` ‖ `deadline` ‖ SHA-256 of `(id, price, metadata, tags)`, so it is bound to this network and contract. Each permit is single-use: `nonce` must equal `get_permit_nonce(creator)`, which then increments. Errors: `PermitSignerMismatch`, `InvalidPermitNonce`, `PermitExpired`; an invalid signature traps. Emits `register` then `regpermt`. |
| `get_permit_nonce(creator)` | — | `creator: Address` | `u64` | Next expected `register_with_permit` nonce for `creator` (`0` if no permit has been used). |
| `get_payment_hold(receipt_id)` | — | `receipt_id: String` | `Option<PaymentHold>` | Read the dispute hold on a payment receipt: `resource_id`, `held_until` (ledger), and `buyer_refund_enabled`. Returns `None` when the receipt has no hold. An expired hold is returned until settlement clears it. |
| `set_fee_tiers(tiers)` | `admin` | `tiers: Vec<FeeTier>` — `FeeTier { min_volume: i128, fee_bps: u32 }`; at most 5 entries; `min_volume` strictly ascending and `>= 0`; `fee_bps` non-increasing, `<= MAX_FEE_BPS`, and `<=` the base `platform_fee_bps`; empty vector clears the schedule | `Result<(), Error>` | Set the volume-tier platform fee schedule. A creator's rate is the `fee_bps` of the highest tier their lifetime settled volume has reached, and the base rate below the first tier or when no tiers are set. Requires `set_fee_config` first. Emits `setftier`. |
| `get_fee_tiers()` | — | — | `Vec<FeeTier>` | The configured tier table, ascending by `min_volume`. Empty when none is set. |
| `get_creator_settled_volume(creator)` | — | `creator: Address` | `i128` | Lifetime settled volume for `creator` in USDC base units. This is the value compared against tier thresholds. Incremented by `settle_payment`. |
| `get_effective_platform_fee_bps(creator)` | — | `creator: Address` | `u32` | Platform fee rate that applies to `creator`'s next sale. |
| `get_payment_fee_split(receipt_id)` | — | `receipt_id: String` | `Option<FeeSplitPreview>` | The fee split snapshotted when the payment was recorded. It does not change when tiers or fees change later. `None` for an unknown receipt. |
| `create_bundle(creator, resource_ids, bundle_price)` | `creator` | `creator: Address`; `resource_ids: Vec<String>` — 1 to 10 distinct ids, each owned by `creator` and `Listed`; `bundle_price: i128` — USDC base units, validated like a resource price | `Result<u64, Error>` | Create a bundle and return its id. Ids start at 1. Emits `bundlecr`. |
| `update_bundle_price(creator, bundle_id, price)` | `creator` | `bundle_id: u64`; `price: i128` | `Result<(), Error>` | Change a bundle's price. Only the bundle's creator may do this. Emits `bundleupd`. |
| `delist_bundle(creator, bundle_id)` | `creator` | `bundle_id: u64` | `Result<(), Error>` | Take a bundle off sale. Emits `bundledl`. |
| `get_bundle(bundle_id)` | — | `bundle_id: u64` | `Result<Bundle, Error>` | Read a bundle: `creator`, `resource_ids`, `price`, `listed`, and timestamps. `NotFound` for an unknown id. |
| `is_bundle_purchasable(bundle_id)` | — | `bundle_id: u64` | `Result<bool, Error>` | True only if the bundle is listed and every member is still `Listed` and owned by the bundle's creator. A tombstoned, frozen, disputed, delisted, or transferred member makes it false. |
| `record_bundle_payment(settler, receipt_id, bundle_id, payer, amount, tx_hash)` | `settler` + `payer` | `receipt_id: String`; `bundle_id: u64`; `payer: Address`; `amount: i128` — must equal the bundle price; `tx_hash: String` | `Result<BundlePayment, Error>` | Record one atomic settlement covering every member, with one receipt and one fee split at the creator's current tier. The receipt is settled on recording and counts toward the creator's settled volume. Errors: `BundleNotPurchasable`, `PaymentAmountMismatch`, `ReceiptAlreadyExists`, `DuplicateTxHash`. Emits `bundlepay`. |
| `get_bundle_payment(receipt_id)` | — | `receipt_id: String` | `Option<BundlePayment>` | Read the anchor for a bundle settlement. `None` for an unknown receipt. |
| `register_batch(creator, items)`                                             | `creator`                                                | `creator: Address`; `items: Vec<BatchRegisterItem>`; max 10 items, each `{ id, price, metadata, tags, content_hash }`                                                                                                                                | `Result<BatchRegisterResult, Error>`   | Register up to 10 resources in one transaction under one creator. Errors `BatchTooLarge` above the cap; otherwise continues past per-item failures and reports the `succeeded` ids and the `failed` `(index, error_code)` pairs.                                                                         |
| `set_price(id, new_price)`                                                   | `creator`                                                | `id: String`; `new_price: i128` — `0 < new_price <= MAX_PRICE`                                                                                                                                                                                       | `Result<(), Error>`                    | Update the resource price. Emits `setprice` with the old and new price.                                                                                                                                                                                                                                  |     |
| `set_price_many(creator, updates)`                                           | `creator`                                                | `creator: Address`; `updates: Vec<BatchPriceUpdate>` — max 10 owned resources                                                                                                                                                                    | `Result<(), Error>`                    | Atomically update multiple prices after one creator authorization. Invalid input leaves all prices unchanged. Emits `setprice` for each changed resource.                                                                                       |
| `update_metadata(id, metadata)`                                              | `creator`                                                | `id: String`; `metadata: String` — new pointer (max 512 bytes, non-empty)                                                                                                                                                                            | `Result<(), Error>`                    | Update the metadata pointer. Emits `updmeta` with the old and new pointer. Errors `MetadataFrozen` once `freeze_metadata` has been called.                                                                                                                                                               |
| `freeze_metadata(id)`                                                        | `creator`                                                | `id: String`                                                                                                                                                                                                                                         | `Result<(), Error>`                    | Permanently freeze the metadata pointer — `update_metadata` errors afterward. Irreversible; errors `AlreadyFrozen` if called twice. Price, listing, tags, and ownership stay mutable. Emits `freeze`.                                                                                                    |
| `set_metadata_pointers(id, pointers, primary)` | `creator` | `id: String`, `pointers: Vec<String>`, `primary: u32` | `Result<(), Error>` | Store up to `MAX_METADATA_POINTERS` (4) redundant pointers (e.g. IPFS + Arweave + hosted) with `pointers[primary]` preferred; sets `metadata` to the primary. Errors `InvalidMetadataPointers` / `MetadataFrozen`. Emits `setptrs` (and `updmeta` if the primary changed). `update_metadata` clears the mirror set. |
| `get_metadata_pointers(id)` | — | `id: String` | `Result<MetadataPointers, Error>` | All metadata pointers plus the primary index; falls back to `[metadata]` with primary `0`. |
| `set_tags(id, tags)`                                                         | `creator`                                                | `id: String`; `tags: Vec<String>` — max 8 tags, each max 32 bytes                                                                                                                                                                                    | `Result<(), Error>`                    | Replace discovery tags. Does not touch `metadata`. Emits `settags` with the previous and next tag lists.                                                                                                                                                                                                 |
| `set_royalty_recipient(id, recipient)`                                       | `creator`                                                | `id: String`; `recipient: Option<Address>`                                                                                                                                                                                                           | `Result<(), Error>`                    | Set or clear a per-resource royalty recipient override. Emits `setroyal` with the old and new recipient.                                                                                                                                                                                                |
| `set_royalties_disabled(id, disabled)`                                      | `creator`                                                | `id: String`; `disabled: bool`                                                                                                                                                                                                                       | `Result<(), Error>`                    | Enable or disable future royalty routing for the resource. Older resources default to false; emits `setroyoff` with old and new values.                                                                                                                                                                  |
| `royalties_disabled(id)`                                                    | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Result<bool, Error>`                  | Read the resource's royalty opt-out flag. Errors `NotFound` for an unknown resource.                                                                                                                                                                                                                     |
| `transfer_ownership(id, new_creator)`                                        | `creator`                                                | `id: String`; `new_creator: Address`                                                                                                                                                                                                                 | `Result<(), Error>`                    | Transfer resource ownership immediately. Errors `AlreadyOwner` if `new_creator` already owns it. Clears any pending `propose_transfer` for the resource.                                                                                                                                                 |
| `transfer_ownership_with_terms(id, new_creator, new_terms_hash, reset_attestation)` | `creator`                                       | `id: String`; `new_creator: Address`; `new_terms_hash: Option<String>` — max 64 bytes; `reset_attestation: bool`                                                                                                                                     | `Result<(), Error>`                    | Transfer ownership while optionally binding a new terms hash to the incoming owner and/or clearing the resource's attestation record atomically. Emits `transfer` and `txfrterms`. Errors `AlreadyOwner`, `TermsHashTooLong`, or `ResourceNotMutable`.                                                   |
| `propose_transfer(id, new_creator)`                                          | `creator`                                                | `id: String`; `new_creator: Address`                                                                                                                                                                                                                 | `Result<(), Error>`                    | Propose a two-step transfer; takes effect only once `new_creator` calls `accept_transfer`.                                                                                                                                                                                                               |
| `accept_transfer(id)`                                                        | proposed `new_creator`                                   | `id: String`                                                                                                                                                                                                                                         | `Result<(), Error>`                    | Accept a proposed transfer. Errors `NoPendingTransfer` if none is pending.                                                                                                                                                                                                                               |
| `cancel_transfer(id)`                                                        | `creator`                                                | `id: String`                                                                                                                                                                                                                                         | `Result<(), Error>`                    | Cancel a proposed transfer. Errors `NoPendingTransfer` if none is pending.                                                                                                                                                                                                                               |
| `set_listed(id, listed)`                                                     | `creator`                                                | `id: String`; `listed: bool`                                                                                                                                                                                                                         | `Result<(), Error>`                    | Set the listing state. Emits `setlisted` with `(old_listed, new_listed)`, even on a no-op transition.                                                                                                                                                                                                    |
| `delist(id)`                                                                 | `creator`                                                | `id: String`                                                                                                                                                                                                                                         | `Result<(), Error>`                    | Convenience; equivalent to `set_listed(id, false)`.                                                                                                                                                                                                                                                      |
| `freeze_resource(id)`                                                        | `creator`                                                | `id: String`                                                                                                                                                                                                                                         | `Result<(), Error>`                    | Move a `Listed`/`Delisted` resource to `Frozen`. Only the creator can move it out again, via `reactivate_resource`.                                                                                                                                                                                       |
| `open_dispute(id, admin)`                                                    | `admin`                                                  | `id: String`; `admin: Address`                                                                                                                                                                                                                       | `Result<(), Error>`                    | Place a `Listed`/`Delisted`/`Frozen` resource under a dispute hold.                                                                                                                                                                                                                                      |
| `resolve_dispute(id, admin, state)`                                          | `admin`                                                  | `id: String`; `admin: Address`; `state: ResourceState` — `Listed`, `Delisted`, or `Frozen`                                                                                                                                                           | `Result<(), Error>`                    | Resolve a `Disputed` resource back to an active state.                                                                                                                                                                                                                                                   |
| `emergency_delist(id, admin, reason)`                                       | `admin`                                                  | `id: String`; `admin: Address`; `reason: String` (free-form admin justification)                                                                                                                                                                       | `Result<(), Error>`                    | Immediately move a `Disputed` resource to `Delisted`. Only the current admin may use this emergency path. Emits `emdelist` with `EmergencyDelistEvent { id, admin, reason }`.                                                                                                                           |
| `tombstone_resource(id, admin)`                                              | `admin`                                                  | `id: String`; `admin: Address`                                                                                                                                                                                                                       | `Result<(), Error>`                    | Permanently retire a resource. Terminal state; also purges it from the derived listing indexes.                                                                                                                                                                                                          |
| `reactivate_resource(id)`                                                    | `creator`                                                | `id: String`                                                                                                                                                                                                                                         | `Result<(), Error>`                    | Reactivate a `Frozen`/`Delisted` resource back to `Listed` after its dispute was resolved. Only the creator may call it; `Disputed`, `Tombstoned`, or moderator-flagged resources have no creator exit. Emits `reactive`.                                                                                                   |
| `list(start, limit)`                                                         | —                                                        | `start: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                                          | `Vec<Resource>`                        | Paginated resource list in insertion order (items only; prefer `list_page` for cursors).                                                                                                                                                                                                                 |
| `list_page(cursor, limit)`                                                   | —                                                        | `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                                         | `CatalogPage`                          | Paginated page with `items` + `next_cursor`.                                                                                                                                                                                                                                                             |
| `list_listed(start, limit)`                                                  | —                                                        | `start: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                                          | `Vec<Resource>`                        | Paginated list of listed-only resources. Delisted resources are skipped; relisted resources reappear.                                                                                                                                                                                                    |
| `list_listed_page(cursor, limit)`                                             | —                                                        | `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                                         | `CatalogPage`                          | Paginated catalog page returning only listed resources with `items` and `next_cursor`.                                                                                                                                                                                                                    |
| `list_by_creator(creator, start, limit)`                                     | —                                                        | `creator: Address`; `start: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                      | `Vec<Resource>`                        | Paginated list of resources currently owned by `creator`, in registration order.                                                                                                                                                                                                                         |
| `list_by_creator_page(creator, cursor, limit)`                               | —                                                        | `creator: Address`; `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                     | `CatalogPage`                          | Paginated list of resources owned by `creator` with `items` and `next_cursor`.                                                                                                                                                                                                                           |
| `list_by_tag(tag, start, limit)`                                             | —                                                        | `tag: String` (normalized to lowercase); `start: u32`; `limit: u32` — capped at 20                                                                                                                                                                   | `Vec<Resource>`                        | Paginated list of resources carrying `tag`, in tag-index insertion order. The lookup tag is normalized to lowercase before querying. Tombstoned resources are excluded from results. Returns an empty vec for unknown tags (not `NotFound`). Each resource entry read has its TTL bumped.                |
| `list_by_tag_page(tag, cursor, limit)`                                       | —                                                        | `tag: String` (normalized to lowercase); `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                               | `CatalogPage`                          | Paginated list of resources carrying `tag` with `items` and `next_cursor`.                                                                                                                                                                                                                               |
| `list_by_dispute_status(flagged, start, limit)`                              | —                                                        | `flagged: bool`; `start: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                         | `Vec<Resource>`                        | Paginated list of resources filtered by whether `dispute_flag` is active, preserving catalog order. Each resource entry read has its TTL bumped.                                                                                                                                                         |
| `list_by_dispute_status_page(flagged, cursor, limit)`                       | —                                                        | `flagged: bool`; `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                        | `CatalogPage`                          | Paginated list of resources filtered by whether `dispute_flag` is active with `items` and `next_cursor`.                                                                                                                                                                                                  |
| `list_by_verification_status(status, cursor, limit)`                         | —                                                        | `status: VerificationStatus`; `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                          | `CatalogPage`                          | Paginated catalog page filtered by verification `status` (`Pending`, `Verified`, `Rejected`, or `Revoked`), preserving catalog order and returning `items` + `next_cursor`. Each scanned index and resource entry has its TTL bumped.                                                                |
| `top_tags(limit)`                                                            | —                                                        | `limit: u32` — capped at `TOP_TAGS_CAP` (20)                                                                                                                                                                                                        | `Vec<TagPopularity>`                   | Return up to `limit` tags ordered by descending successful-registration count, then lexicographically for ties. Each entry is `TagPopularity { tag, count }`; counters saturate at `u32::MAX` and are unchanged by `set_tags` or tombstoning.                                                           |
| `list_by_state(state, cursor, limit)`                                        | —                                                        | `state: ResourceState` — one of `Listed`, `Delisted`, `Frozen`, `Disputed`, `Tombstoned`; `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                              | `CatalogPage`                          | Paginated list of resources whose lifecycle state exactly matches `state`, preserving catalog order. Unlike the boolean `listed` projection, this distinguishes all five states. Returns a `CatalogPage` with `items` and `next_cursor`. Each resource entry read has its TTL bumped.                    |
| `get(id)`                                                                    | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Result<Resource, Error>`              | Read a single resource. Errors `NotFound` if absent.                                                                                                                                                                                                                                                     |
| `get_resource_state(id)`                                                     | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Result<ResourceState, Error>`              | Read the current lifecycle state of a resource. Errors `NotFound` if absent.                                                                                                                                                                                                                                   |
| `get_many(ids)`                                                              | —                                                        | `ids: Vec<String>` — capped at 20                                                                                                                                                                                                                    | `Result<Vec<Option<Resource>>, Error>` | Batch read resources in input order. Missing IDs return `None`; oversized batches error `BatchTooLarge`.                                                                                                                                                                                                 |
| `get_resource_states(ids)` | — | `ids: Vec<String>` (max 20) | `Result<Vec<Option<ResourceState>>, Error>` | Batch lifecycle-state read in input order; unknown or malformed ids are `None`. More than 20 ids fails with `BatchTooLarge`. Does not bump TTLs. |
| `exists(id)`                                                                 | —                                                        | `id: String`                                                                                                                                                                                                                                         | `bool`                                 | Whether a resource is registered.                                                                                                                                                                                                                                                                        |
| `exists_many(ids)`                                                           | —                                                        | `ids: Vec<String>`                                                                                                                                                                                                                                   | `Result<Vec<bool>, Error>`             | Batch existence check. Returns a `Vec<bool>` parallel to `ids`: `result[i]` is `true` iff `ids[i]` is registered. IDs that fail format validation are treated as absent (`false`). Capped at `MAX_BATCH_READ` (20) IDs; larger batches fail with `BatchTooLarge` before any storage read. TTL is bumped for every found entry. Useful for server-side bulk validation before publishing or reconciliation. |
| `get_owner(id)`                                                              | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Result<Address, Error>`               | Fetch the resource's current owner. Errors `NotFound` if absent.                                                                                                                                                                                                                                         |
| `get_owner_many(ids)`                                                        | —                                                        | `ids: Vec<String>` — capped at 20                                                                                                                                                                                                                    | `Result<Vec<Option<Address>>, Error>`  | Batch read resource owners in input order. Missing IDs return `None`; invalid IDs error `InvalidResourceId`; oversized batches error `BatchTooLarge`.                                                                                                                                                   |
| `count()`                                                                    | —                                                        | —                                                                                                                                                                                                                                                    | `u32`                                  | Total resources ever successfully registered (monotonic; not decremented on transfer).                                                                                                                                                                                                                   |
| `listed_count()`                                                             | —                                                        | —                                                                                                                                                                                                                                                    | `u32`                                  | Number of resources currently in the `Listed` state.                                                                                                                                                                                                                                                     |
| `creator_resource_count(creator)`                                            | —                                                        | `creator: Address`                                                                                                                                                                                                                                   | `u32`                                  | Number of resources currently owned by `creator` (moves with `transfer_ownership`/`accept_transfer`, unlike `count`).                                                                                                                                                                                    |
| `creator_listed_count(creator)`                                              | —                                                        | `creator: Address`                                                                                                                                                                                                                                   | `u32`                                  | Number of resources owned by `creator` that are currently `Listed`. Follows every listed-state transition and moves with `transfer_ownership`/`accept_transfer`; the per-creator counterpart of `listed_count`.                                                                                          |
| `creator_earnings_estimate(creator)`                                         | —                                                        | `creator: Address`                                                                                                                                                                                                                                   | `CreatorEarningsEstimate`              | Return the total USDC stroops earned by `creator` across all settled payment receipts, without re-scanning history. Returns `{ creator, total_settled: i128, settled_count: u32 }`. A creator with no settled payments returns zeros — never errors.                                                      |
| `registry_info()`                                                            | —                                                        | —                                                                                                                                                                                                                                                    | `RegistryInfo`                         | Discover the registry name, crate version, resource schema version, and network id.                                                                                                                                                                                                                      |
| `contract_version()`                                                         | —                                                        | —                                                                                                                                                                                                                                                    | `ContractVersion`                      | Return the crate version and resource schema version.                                                                                                                                                                                                                                                    |
| `resource_schema_version()` | — | — | `u32` | Return `RESOURCE_SCHEMA_VERSION` as a bare integer for feature detection without decoding `contract_version`. |
| `admin()`                                                                    | —                                                        | —                                                                                                                                                                                                                                                    | `Option<Address>`                      | Current contract admin address, if any has been set.                                                                                                                                                                                                                                                     |
| `pending_admin()`                                                            | —                                                        | —                                                                                                                                                                                                                                                    | `Option<Address>`                      | Pending nominated admin address, if a nomination is in flight.                                                                                                                                                                                                                                           |
| `pending_admin_expiry()`                                                     | —                                                        | —                                                                                                                                                                                                                                                    | `Option<u32>`                          | Ledger sequence at which the pending admin nomination expires, if one is active.                                                                                                                                                                                                                           |
| `nominate_new_admin(new_admin)`                                              | current `admin` (or `new_admin` for the first-ever call) | `new_admin: Address`                                                                                                                                                                                                                                 | `Result<(), Error>`                    | If no admin is set yet, bootstraps `new_admin` as admin directly. Otherwise nominates `new_admin` as pending admin; takes effect once they call `accept_admin`. Errors `SameAdmin` / `PendingAdminAlreadySet`.                                                                                           |
| `accept_admin(new_admin)`                                                    | pending admin                                            | `new_admin: Address`                                                                                                                                                                                                                                 | `Result<(), Error>`                    | Accept a pending admin nomination. Errors `PendingAdminNotSet` if `new_admin` doesn't match the pending nomination.                                                                                                                                                                                      |
| `cancel_admin_nomination()` | `admin` | — | `Result<(), Error>` | Cancel the pending admin nomination before it is accepted; the cancelled nominee can no longer accept. Errors `AdminNotSet` / `PendingAdminNotSet`. Emits `nomcancel`. |
| `bootstrap_dual_admin(admin, recovery_admin)` | `admin` + `recovery_admin` | `admin: Address`, `recovery_admin: Address` | `Result<(), Error>` | Optional dual-key bootstrap: sets the admin and a distinct recovery admin in one call. Only before any admin exists (`AdminAlreadySet`). Emits `setadmin` and `setrecov`. |
| `recovery_admin()` | — | — | `Option<Address>` | The configured recovery admin, if any. |
| `set_recovery_admin(recovery_admin)` | `admin` | `recovery_admin: Option<Address>` | `Result<(), Error>` | Set or clear the recovery admin (must differ from admin). Emits `setrecov`. |
| `recover_admin(new_admin)` | recovery admin | `new_admin: Address` | `Result<(), Error>` | Replace a lost admin key immediately and clear any pending nomination. Errors `RecoveryAdminNotSet` / `SameAdmin` (target is the current admin, the recovery admin, or a live pending admin). Emits `recover`. |
| `set_terms_hash(creator, terms_hash)`                                        | `creator`                                                | `creator: Address`; `terms_hash: String` — max 64 bytes                                                                                                                                                                                              | `Result<(), Error>`                    | Store a hash of the creator's accepted marketplace terms.                                                                                                                                                                                                                                                |
| `get_terms_hash(creator)`                                                    | —                                                        | `creator: Address`                                                                                                                                                                                                                                   | `Result<String, Error>`                | Fetch a creator's terms hash. Falls back to the registry-wide terms if no creator-specific entry exists. Errors `NotFound` if neither is set.                                                                                                                                                            |
| `set_registry_terms_hash(terms_hash)`                                        | `admin`                                                  | `terms_hash: String` — max 64 bytes                                                                                                                                                                                                                  | `Result<(), Error>`                    | Store the vault's canonical listing terms hash. Returned by `get_terms_hash` as fallback when a creator has not stored their own terms.                                                                                                                                                                  |
| `get_memo_hash(id)`                                                          | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Option<BytesN<32>>`                   | Fetch the memo hash recorded at registration by `register_with_memo`, or `None` for any other resource.                                                                                                                                                                                                  |
| `set_verification_status(id, verifier, status, attestation_hash)`            | `verifier`                                               | `id: String`; `verifier: Address`; `status: VerificationStatus`; `attestation_hash: Option<String>`                                                                                                                                                  | `Result<(), Error>`                    | Mirror off-chain verification status on-chain. Hashes are stored as `algorithm:digest`; untagged hashes are memoized as `sha256:<digest>`. Emits `verify` with old status, new status, and the stored hash.                                                                                              |
| `revoke_attestation(id, verifier, reason_hash)`                              | `verifier`                                               | `id: String`; `verifier: Address`; `reason_hash: String` — max 64 bytes                                                                                                                                                                             | `Result<(), Error>`                    | Revoke an active attestation, updating status to `Revoked` and storing a public reason hash while preserving verifier history. Emits `attrevk`.                                                                                                                                                        |
| `get_attestation_reason_hash(id)`                                            | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Result<String, Error>`                | Fetch the stored revocation reason hash for a revoked resource attestation. Errors `NotFound` if absent.                                                                                                                                                                                                |
| `get_attestation_hash(id)`                                                   | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Option<String>`                       | Fetch the optional version-tagged off-chain attestation hash recorded for a resource.                                                                                                                                                                                                                    |
| `compute_attestation_hash(id, status, document_hash)` | — | `id: String`, `status: VerificationStatus`, `document_hash: BytesN<32>` | `String` | Pure: returns `sha256:<hex>` of `"mindvault-attestation-v1" \|\| u32_be(len(id)) \|\| id \|\| u32_be(status) \|\| document_hash`, so off-chain clients can recompute the expected attestation hash without trusting a wallet. |
| `verify_attestation_hash(id, status, document_hash)` | — | `id: String`, `status: VerificationStatus`, `document_hash: BytesN<32>` | `bool` | `true` when the resource is in `status` and its stored attestation hash equals `compute_attestation_hash(...)`. |
| `add_verifier(verifier)`                                                     | `admin`                                                  | `verifier: Address`                                                                                                                                                                                                                                  | `Result<(), Error>`                    | Grant the verifier role, authorizing `set_verification_status`. Errors `AdminNotSet` if no admin has been set yet.                                                                                                                                                                                       |
| `remove_verifier(verifier)`                                                  | `admin`                                                  | `verifier: Address`                                                                                                                                                                                                                                  | `Result<(), Error>`                    | Revoke the verifier role.                                                                                                                                                                                                                                                                                |
| `rotate_verifier(old_verifier, new_verifier)`                              | `admin`                                                  | `old_verifier: Address`; `new_verifier: Address`                                                                                                                                                                                                      | `Result<(), Error>`                    | Atomically replace a registered verifier with a new key. Rejects an unregistered old key, an already-registered new key, and same-key rotation. Emits `verrot` with both keys and the ledger sequence.                                                                 |
| `is_verifier(address)`                                                       | —                                                        | `address: Address`                                                                                                                                                                                                                                   | `bool`                                 | Whether `address` currently holds the verifier role.                                                                                                                                                                                                                                                     |
| `list_role_members(role, cursor, limit)` | — | `role: RoleKind` (`Admin`/`Verifier`/`Moderator`/`Settler`), `cursor: u32`, `limit: u32` (capped at 20) | `RolePage { members, next_cursor }` | Read-only, deterministic page of role holders in grant order. Each non-admin role tracks at most 50 members (extra grants fail with `BatchTooLarge`); grants made before the index existed are not listed. See `docs/role-inventory.md`. |
| `get_verifier_status_history(verifier, cursor, limit)`                       | —                                                        | `verifier: Address`; `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                   | `VerifierStatusPage`                   | Return a page of verification status changes performed by `verifier`, in chronological order (oldest first). Each entry is a `VerifierStatusEntry { resource_id, old_status, new_status, attestation_hash, ledger }`. Returns an empty page for a verifier with no history — never errors.              |
| `add_moderator(moderator)`                                                   | `admin`                                                  | `moderator: Address`                                                                                                                                                                                                                                 | `Result<(), Error>`                    | Grant the moderator role, authorizing `flag_resource` and `unflag_resource`. Errors `AdminNotSet` if no admin has been set yet.                                                                                                                                                                          |
| `remove_moderator(moderator)`                                                | `admin`                                                  | `moderator: Address`                                                                                                                                                                                                                                 | `Result<(), Error>`                    | Revoke the moderator role.                                                                                                                                                                                                                                                                               |
| `is_moderator(address)`                                                      | —                                                        | `address: Address`                                                                                                                                                                                                                                   | `bool`                                 | Whether `address` currently holds the moderator role.                                                                                                                                                                                                                                                    |
| `flag_resource(id, moderator, reason)`                                       | `moderator`                                              | `id: String`; `moderator: Address`; `reason: FlagReason`                                                                                                                                                                                             | `Result<(), Error>`                    | Set `Resource.dispute_flag` to `Flagged(reason)`. Flagging is informational — it does not delist or delete the resource. Re-flagging an already-flagged resource replaces the reason. Errors `Unauthorized` if caller lacks the moderator role. Emits `flag`.                                            |
| `unflag_resource(id, moderator)`                                             | `moderator`                                              | `id: String`; `moderator: Address`                                                                                                                                                                                                                   | `Result<(), Error>`                    | Clear `Resource.dispute_flag` to `NoFlag`. No-op if the resource is not currently flagged (event still emitted). Errors `Unauthorized` if caller lacks the moderator role. Emits `unflag`.                                                                                                               |
| `set_flag_reason_hash(id, moderator, reason_hash)`                           | `moderator`                                              | `id: String`; `moderator: Address`; `reason_hash: String` — max 64 bytes                                                                                                                                                                             | `Result<(), Error>`                    | Store a hash of a moderator's off-chain dispute reason writeup for the resource, independent of `flag_resource`'s fixed `FlagReason` code. Replaces any existing hash. Errors `Unauthorized` if caller lacks the moderator role. Emits `flagrsn`.                                                        |
| `set_flag_resolution_window(window_ledgers)` | `admin` | `window_ledgers: u32` — `0` disables, max `MAX_FLAG_RESOLUTION_WINDOW` | `Result<(), Error>` | Set how many ledgers a moderator has to resolve a new flag. Errors `InvalidFlagResolutionWindow` above the max. Emits `flagwin`. |
| `flag_resolution_window()` | — | — | `u32` | Configured flag resolution window in ledgers (`0` = no deadline). |
| `get_flag_deadline(id)` | — | `id: String` | `Option<u32>` | Ledger after which the active flag on `id` is overdue; `None` if unflagged or flagged without a window. |
| `is_flag_overdue(id)` | — | `id: String` | `bool` | Whether the active flag on `id` has passed its resolution deadline (escalate to admin). |
| `force_resolve_flag(id, admin)` | `admin` | `id: String`; `admin: Address` | `Result<(), Error>` | Clear an overdue flag a moderator never resolved. Errors `NotFlagged` or `FlagNotOverdue`. Emits `flagfrc` and `unflag`. |
| `get_flag_reason_hash(id)`                                                   | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Result<String, Error>`                | Fetch the moderator dispute reason hash stored for a resource. Errors `NotFound` if absent.                                                                                                                                                                                                              |
| `is_flagged(id)`                                                             | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Result<bool, Error>`                  | Whether the resource currently carries a dispute flag (`dispute_flag` is `Flagged(_)`). Errors `NotFound` for an unknown id. Available while paused.                                                                                                                                                     |
| `flag_details(id)`                                                           | —                                                        | `id: String`                                                                                                                                                                                                                                         | `Result<FlagDetails, Error>`           | One read of a resource's moderation state: `dispute_flag`, `reason_hash` (`None` until `set_flag_reason_hash` is called), and `last_moderator` (whoever last called `flag_resource`, `unflag_resource`, or `set_flag_reason_hash` on it; `None` if no moderator has). Errors `NotFound` for an unknown id. Available while paused. |
| `set_fee_config(config)`                                                     | `admin`                                                  | `config: FeeConfig`                                                                                                                                                                                                                                  | `Result<(), Error>`                    | Store registry fee and royalty basis points. Emits `setfee`.                                                                                                                                                                                                                                             |
| `get_fee_config()`                                                           | —                                                        | —                                                                                                                                                                                                                                                    | `Option<FeeConfig>`                    | Fetch the current registry fee config, if set.                                                                                                                                                                                                                                                           |
| `set_fee_recipient(recipient)`                                                | `admin`                                                  | `recipient: Option<Address>`                                                                                                                                                                                                                        | `Result<(), Error>`                    | Update only the configured fee recipient while preserving existing fee rates. Errors `FeeConfigNotSet` if no config exists. Emits `setfee`.                                                                                                                                                              |
| `set_fee_destination(config)`                                                | `admin`                                                  | `config: FeeDestinationConfig` — `bps` share of the platform fee (0–10 000) and `destination` (`None`, `Burn`, or `Charity(address)`)                                                                                                                       | `Result<(), Error>`                    | Set or clear the burn/charity route without changing the base fee config. Emits `setdest`; the event records policy, not token movement.                                                                                                                                                         |
| `get_fee_destination()`                                                      | —                                                        | —                                                                                                                                                                                                                                                    | `FeeDestinationConfig`                 | Fetch the current fee-destination policy, defaulting to `None` with zero bps.                                                                                                                                                                                                                              |
| `preview_fee_split(amount)`                                                  | —                                                        | `amount: i128` — proposed sale amount / price in USDC stroops                                                                                                                                                                                        | `Result<FeeSplitPreview, Error>`       | Calculate exact integer platform, destination, recipient, royalty fees, and creator remainder for a price before payment recording. Validates amount bounds.                                                                                                               |
| `preview_fee_split_for_resource(resource_id, amount)`                       | —                                                        | `resource_id: String`; `amount: i128`                                                                                                                                                                                                                 | `Result<FeeSplitPreview, Error>`        | Preview the same fee split using the resource's royalty opt-out flag; platform and destination fees are unchanged.                                                                                                                                                                                       |
| `repair_index(ids)`                                                          | `admin`                                                  | `ids: Vec<String>` — authoritative ordered id list                                                                                                                                                                                                   | `Result<(), Error>`                    | Rebuild the pagination index and `Count` from an admin-supplied id list. Rejects duplicates with `DuplicateInRepair`. Emits `reindex`.                                                                                                                                                                   |
| `repair_index_chunk(ids, cursor)`                                            | `admin`                                                  | `ids: Vec<String>` — next slice of the authoritative list, ≤ `REPAIR_INDEX_CHUNK_CAP` (50); `cursor: u32` — catalog position to write at, ≤ current `Count`                                                                                          | `Result<u32, Error>`                   | Bounded, resumable rebuild for large registries: writes `ids` into `Index(cursor..)` and sets `Count` to `cursor + ids.len()`, returning the cursor for the next call. Interrupted repairs resume from the last returned cursor. Errors `BatchTooLarge` above the cap, `InvalidRepairCursor` past `Count`, `NotFound`, `DuplicateInRepair`. Emits `reindex` per chunk. |
| `repair_tag_index(ids)`                                                      | `admin`                                                  | `ids: Vec<String>` — authoritative ordered id list                                                                                                                                                                                                   | `Result<(), Error>`                    | Rebuild tag indexes from registered resources. Emits `retagidx`.                                                                                                                                                                                                                                         |
| `record_payment(settler, receipt_id, resource_id, payer, amount, tx_hash)`   | `settler` + `payer`                                      | `settler: Address` — holder of the settler role; `receipt_id: String` — unique, 1-64 bytes; `resource_id: String`; `payer: Address`; `amount: i128` — `> 0`; `tx_hash: String` — 1-128 bytes                                                         | `Result<(), Error>`                    | Record an x402/Soroban payment receipt in `Escrowed` state and index it under `(resource_id, payer)`. Emits `payment` and a `nomemo` provenance warning — prefer `record_payment_with_memo`.                                                                                                                                                                                   |
| `record_payment_idempotent(settler, receipt_id, resource_id, payer, amount, tx_hash)` | `settler` + `payer`                                      | Same as `record_payment`; returns existing receipt if identical duplicate already exists.                                                                                                                                                           | `Result<PaymentReceipt, Error>`        | Idempotent payment recording. Returns stored receipt if arguments match existing record, otherwise writes new receipt. Emits `payment` on fresh write.                                                                                                                   |
| `record_payment_with_memo(settler, receipt_id, resource_id, payer, amount, tx_hash, memo)` | `settler` + `payer` | Same as `record_payment`, plus `memo: String` — the settlement tx `MEMO_TEXT`, must be `mv:<resource_id>` | `Result<(), Error>` | Record a payment receipt whose settlement memo proves which resource was paid for. Errors `InvalidPaymentMemo` on a non-canonical memo. Emits `payment`. |
| `get_payment_memo(receipt_id)` | — | `receipt_id: String` | `Option<String>` | Canonical memo stored for a receipt by `record_payment_with_memo`, or `None`. |
| `settle_payment(settler, receipt_id)`                                        | `settler`                                                | `settler: Address`; `receipt_id: String`                                                                                                                                                                                                             | `Result<(), Error>`                    | Advance a receipt from `Escrowed` to `Settled`. Errors `InvalidPaymentTransition` if it is not escrowed. Emits `settle`.                                                                                                                                                                                 |
| `get_payment(receipt_id)`                                                    | —                                                        | `receipt_id: String`                                                                                                                                                                                                                                 | `Result<PaymentReceipt, Error>`        | Fetch a receipt by id. Errors `NotFound` if absent. Bumps the entry's TTL.                                                                                                                                                                                                                               |
| `get_payment_receipt(resource_id, payer)`                                    | —                                                        | `resource_id: String`; `payer: Address`                                                                                                                                                                                                              | `Result<PaymentReceipt, Error>`        | Fetch the most recent receipt recorded for the pair, via the `PaymentIndex` secondary index. Errors `NotFound` if absent.                                                                                                                                                                                |
| `payment_receipt_page(buyer, resource_id, cursor, limit)`                     | —                                                        | `buyer: Option<Address>`; `resource_id: Option<String>`; `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                               | `Result<PaymentReceiptPage, Error>`    | Deterministic cursor-paginated list of payment receipts filtered by optional buyer and/or resource.                                                                                                                                                                       |
| `list_payment_receipts_page(cursor, limit)`                                  | —                                                        | `cursor: u32`; `limit: u32` — capped at `LIST_PAGE_CAP` (20)                                                                                                                                                                                         | `Result<PaymentReceiptPage, Error>`    | Deterministic cursor-paginated list of all payment receipts.                                                                                                                                                                                                              |
| `set_refund_window(admin, window_ledgers)`                                   | current `admin`                                          | `admin: Address`; `window_ledgers: u32` — 1 to `MAX_REFUND_WINDOW_LEDGERS`                                                                                                                                                                            | `Result<(), Error>`                    | Set the creator refund window for payments settled after this call. Existing deadlines are unchanged. Emits `refwin`.                                                                                                                                                                                     |
| `refund_window()`                                                           | —                                                        | —                                                                                                                                                                                                                                                    | `u32`                                  | Read the configured refund window in ledgers; defaults to `DEFAULT_REFUND_WINDOW_LEDGERS` (one day).                                                                                                                                                                                                     |
| `record_creator_refund(creator, refund_id, payment_receipt_id, recipient, amount, tx_hash)` | payment `creator` | `creator: Address`; `refund_id: String`; `payment_receipt_id: String`; `recipient: Address`; `amount: i128`; `tx_hash: String`                                                                                                     | `Result<(), Error>`                    | Record a completed external refund within the payment's deadline. The creator who received the payment must authorize; recipient must be the original payer. Cumulative refunds cannot exceed the payment amount. Emits `refund`.                                                                          |
| `record_admin_refund(admin, refund_id, payment_receipt_id, recipient, amount, tx_hash)` | current `admin`                                           | `admin: Address`; `refund_id: String`; `payment_receipt_id: String`; `recipient: Address`; `amount: i128`; `tx_hash: String`                                                                                                        | `Result<(), Error>`                    | Admin override for recording a refund after the deadline or without creator authorization. Payer and cumulative amount constraints still apply. Emits `refund`.                                                                                                                                           |
| `get_refund(refund_id)`                                                      | —                                                        | `refund_id: String`                                                                                                                                                                                                                                  | `Result<RefundReceipt, Error>`         | Fetch a refund record by its id. Errors `NotFound` if absent.                                                                                                                                                                                                                                              |
| `get_refunded_amount(payment_receipt_id)`                                    | —                                                        | `payment_receipt_id: String`                                                                                                                                                                                                                         | `Result<i128, Error>`                  | Read the cumulative amount recorded as refunded for a payment. Errors `NotFound` if the payment receipt is absent.                                                                                                                                                                                        |
| `get_refund_deadline(payment_receipt_id)`                                     | —                                                        | `payment_receipt_id: String`                                                                                                                                                                                                                         | `Result<u32, Error>`                   | Read the exclusive ledger deadline for creator refunds of a settled payment.                                                                                                                                                                                                                              |
| `get_remaining_refundable(payment_receipt_id)`                                 | —                                                        | `payment_receipt_id: String`                                                                                                                                                                                                                         | `Result<i128, Error>`                  | Read the remaining refundable balance for a settled payment receipt. Errors `NotFound` if the receipt is absent.                                                                                                                                                                                           |
| `anchor_purchase_receipt(service, resource_id, buyer, receipt_hash)`         | `verifier`                                               | `service: Address`; `resource_id: String`; `buyer: Address`; `receipt_hash: String`                                                                                                                                                                  | `Result<(), Error>`                    | Anchor an immutable purchase receipt hash. Duplicate buyer/resource anchors error `DuplicateReceipt`. Emits `anchor`.                                                                                                                                                                                    |
| `attempt_anchor_purchase_receipt(service, resource_id, buyer, receipt_hash)` | `verifier`                                               | `service: Address`; `resource_id: String`; `buyer: Address`; `receipt_hash: String`                                                                                                                                                                  | `Result<bool, Error>`                  | Same anchor, but a rejected attempt emits `anchrfail` and returns `false` instead of reverting. Authorization failures still revert.                                                                                                                                                                     |
| `override_purchase_receipt_anchor(admin, resource_id, buyer, new_receipt_hash)` | `admin`                                                  | `admin: Address`; `resource_id: String`; `buyer: Address`; `new_receipt_hash: String`                                                                                                                                                                | `Result<(), Error>`                    | Override an existing purchase receipt anchor. Errors `NotFound` if it does not exist. Emits `anchor`.                                                                                                                                                                                                  |
| `get_purchase_receipt(resource_id, buyer)`                                   | —                                                        | `resource_id: String`; `buyer: Address`                                                                                                                                                                                                              | `Result<PurchaseReceiptAnchor, Error>` | Fetch a purchase receipt anchor. Errors `NotFound` if absent.                                                                                                                                                                                                                                            |
| `get_anchor_attempts(resource_id, buyer)`                                    | —                                                        | `resource_id: String`; `buyer: Address`                                                                                                                                                                                                              | `Result<AnchorAttempts, Error>`        | Rejected `attempt_anchor_purchase_receipt` count and last-attempt ledger for the pair; both `0` when it was never rejected or its anchor has since been written.                                                                                                                                         |
| `get_anchor_status(resource_id, buyer)` | — | `resource_id: String`; `buyer: Address` | `Result<Option<AnchorStatus>, Error>` | Anchor lifecycle status derived from existing records: `None` (no anchor activity), `Pending` (rejected attempts, retries allowed), `Confirmed` (anchor written) or `Failed` (failure recorded or attempts exhausted). Pre-existing anchors read as `Confirmed`. |
| `record_anchor_failure(settler, resource_id, buyer, receipt_hash)` | `settler` | `settler: Address`; `resource_id: String`; `buyer: Address`; `receipt_hash: String` | `Result<(), Error>` | Durably record a `VerifierUnavailable` anchor failure for `(resource_id, buyer)` and emit `anchrfail`. Last-write-wins; clears any stale failure record if already anchored. |
| `get_anchor_failure(resource_id, buyer)` | — | `resource_id: String`; `buyer: Address` | `Result<AnchorFailure, Error>` | Read the outstanding `AnchorFailure` record for `(resource_id, buyer)`. Errors `NotFound` when no unresolved failure exists. |
| `retry_anchor_purchase_receipt(settler, resource_id, buyer, receipt_hash)` | `settler` | `settler: Address`; `resource_id: String`; `buyer: Address`; `receipt_hash: String` | `Result<bool, Error>` | Settler retry hook requiring `receipt_hash` to match the recorded payment's `tx_hash`. Emits `anchor` and returns `true` on success (or idempotent match); otherwise persists `AnchorFailure`, emits `anchrfail`, and returns `false`. |
| `buy_lease(holder, resource_id, tier, amount, tx_hash)`                      | `holder`                                                 | `holder: Address`; `resource_id: String`; `tier: LeaseTier` — `Hour`, `Day`, or `Week`; `amount: i128` — must equal `lease_price(resource_id, tier)`; `tx_hash: String` — 1-128 bytes                                                                 | `Result<Lease, Error>`                 | Record a time-limited access lease in `Pending` state, to be confirmed by `settle_lease`. Requires a `Listed` resource (`ResourceNotMutable`), the exact lease price (`PaymentAmountMismatch`), and no pending or unexpired active lease for the pair (`AlreadyRegistered`). Emits `lease`.                |
| `renew_lease(holder, resource_id, tier, amount, tx_hash)`                    | `holder`                                                 | `holder: Address`; `resource_id: String`; `tier: LeaseTier`; `amount: i128`; `tx_hash: String` — 1-128 bytes                                                                                                                         | `Result<Lease, Error>`                 | Renew the same holder/resource lease without an access gap. The stored record's resource and holder must match its key; resource ownership transfer does not change the lease binding. Emits `leasernw`.                                                                                   |
| `record_lease(settler, holder, resource_id, tier, amount, tx_hash)`          | `settler` + `holder`                                     | `settler: Address` — holder of the settler role; then as `buy_lease`                                                                                                                                                                                 | `Result<Lease, Error>`                 | Settler-recorded lease: the same checks as `buy_lease`, written directly in `Active` state because the settler has already confirmed the payment. Emits `lease`.                                                                                                                                         |
| `settle_lease(settler, resource_id, holder)`                                 | `settler`                                                | `settler: Address`; `resource_id: String`; `holder: Address`                                                                                                                                                                                         | `Result<Lease, Error>`                 | Advance a `Pending` lease to `Active`. Errors `NotFound` without a lease and `InvalidPaymentTransition` if it is not `Pending`. Emits `leasesetl`.                                                                                                                                                        |
| `revoke_lease(resource_id, holder)`                                          | `creator`                                                | `resource_id: String`; `holder: Address`                                                                                                                                                                                                             | `Result<Lease, Error>`                 | Revoke a `Pending` or `Active` lease; terminal and immediate. Errors `NotFound` without a lease and `InvalidPaymentTransition` if already `Revoked`. Emits `leaserevk`.                                                                                                                                  |
| `get_lease(resource_id, holder)`                                             | —                                                        | `resource_id: String`; `holder: Address`                                                                                                                                                                                                             | `Result<Lease, Error>`                 | Fetch the lease recorded for the pair, whatever its state. Errors `NotFound` if none exists. Bumps the entry's TTL.                                                                                                                                                                                      |
| `set_access_policy(id, policy)` | `creator` | `id: String`; `policy: AccessPolicy` — `Public` (default) or `Allowlist`. | `Result<(), Error>` | Sets who may purchase or lease the resource. Blocked while the registry is paused; errors `NotFound`, `ResourceNotMutable`. Switching back and forth keeps existing grants. Emits `accpolicy`. |
| `get_access_policy(id)` | — | `id: String` | `Result<AccessPolicy, Error>` | Returns `Public` when no policy has been set. Errors `NotFound`. |
| `grant_buyer_access(id, buyers)` | `creator` | `id: String`; `buyers: Vec<Address>` — at most `MAX_ALLOWLIST_BATCH` (20) per call. | `Result<(), Error>` | Adds buyers to the allowlist. Errors `BatchTooLarge`, `NotFound`, `ResourceNotMutable`. Emits `alwgrant`. |
| `revoke_buyer_access(id, buyers)` | `creator` | `id: String`; `buyers: Vec<Address>` — at most `MAX_ALLOWLIST_BATCH` (20) per call. | `Result<(), Error>` | Removes buyers from the allowlist. Affects future purchases and leases only; receipts and leases already recorded keep their terms. Errors `BatchTooLarge`, `NotFound`, `ResourceNotMutable`. Emits `alwrevoke`. |
| `has_buyer_access(id, buyer)` | — | `id: String`; `buyer: Address` | `Result<bool, Error>` | `true` for any buyer on a `Public` resource, and for allowlisted buyers on an `Allowlist` resource. Errors `NotFound`. |
| `set_subscription_plan(id, period_secs, price_per_period, grace_secs)` | `creator` | `id: String`; `period_secs: u64` — `1..=MAX_SUBSCRIPTION_PERIOD_SECS` (366 days); `price_per_period: i128` — `(0, MAX_PRICE]`; `grace_secs: u64` — `<= period_secs`. | `Result<(), Error>` | Creates or replaces the plan. Replacement changes terms for new subscriptions only. Blocked while the registry is paused; errors `InvalidSubscriptionPlan`, `NotFound`, `ResourceNotMutable`. Emits `subplan`. |
| `get_subscription_plan(id)` | — | `id: String` | `Result<SubscriptionPlan, Error>` | Returns the current plan. Errors `NotFound`. |
| `disable_subscription_plan(id)` | `creator` | `id: String` | `Result<(), Error>` | Blocks new subscriptions and extensions. Existing terms and `subscription_status` are unchanged. Errors `NotFound`, `ResourceNotMutable`. Emits `subdisbl`. |
| `subscribe(settler, holder, resource_id, amount, tx_hash)` | `settler` + `holder` | `settler: Address` — settler role; `holder: Address`; `resource_id: String`; `amount: i128` — must equal `price_per_period`; `tx_hash: String` — max 128 bytes | `Result<Subscription, Error>` | Records a settler-confirmed term starting at `max(now, current expiry)`. Blocked while either pause is active; errors `NotSettler`, `BuyerNotAllowlisted`, `SubscriptionPlanInactive`, `PaymentAmountMismatch`, `SubscriptionOverflow`. Emits `subscribe`. |
| `extend_subscription(settler, holder, resource_id, amount, tx_hash)` | `settler` + `holder` | Same as `subscribe` | `Result<Subscription, Error>` | Same checks and math as `subscribe`, but requires an existing subscription record (`NotFound` otherwise). Emits `subscribe`. |
| `subscription_status(holder, resource_id)` | — | `holder: Address`; `resource_id: String` | `Result<SubscriptionStatus, Error>` | `Active`, `GracePeriod`, or `Expired` at the current ledger timestamp. Errors `NotFound`. |
| `get_subscription(holder, resource_id)` | — | `holder: Address`; `resource_id: String` | `Result<Subscription, Error>` | Returns the recorded term. Errors `NotFound`. |
| `lease_is_active(resource_id, holder)`                                       | —                                                        | `resource_id: String`; `holder: Address`                                                                                                                                                                                                             | `bool`                                 | `true` while a lease exists for the pair, is `Active`, and the current ledger is below its `expiry_ledger`. Never errors.                                                                                                                                                                                 |
| `lease_price(resource_id, tier)`                                             | —                                                        | `resource_id: String`; `tier: LeaseTier`                                                                                                                                                                                                             | `Result<i128, Error>`                  | The resource's current price times the tier multiplier (`LEASE_HOUR_MULTIPLIER` 1, `LEASE_DAY_MULTIPLIER` 5, `LEASE_WEEK_MULTIPLIER` 20). Errors `NotFound` for an unknown resource.                                                                                                                     |
| `list_holder_leases_page(holder, cursor, limit)`                             | —                                                        | `holder: Address`; `cursor: u32` — global resource index; `limit: u32` — scanned entries, capped at 20                                                                                                                                             | `LeasePage`                             | List active, unexpired leases in registration order. Cursor uses the global resource catalog; expired, revoked, and other-holder leases are skipped. A zero limit returns an empty page without advancing the cursor.                                                                                     |
| `extend_resource_ttl(creator, resource_id)`                                  | `creator`                                                | `creator: Address`; `resource_id: String`                                                                                                                                                                                                            | `Result<(), Error>`                    | Refresh a resource's persistent storage TTL. Emits `ttlext`.                                                                                                                                                                                                                                             |
| `add_settler(settler)`                                                       | `admin`                                                  | `settler: Address`                                                                                                                                                                                                                                   | `Result<(), Error>`                    | Grant the settler role. Emits `addsettlr`.                                                                                                                                                                                                                                                               |
| `remove_settler(settler)`                                                    | `admin`                                                  | `settler: Address`                                                                                                                                                                                                                                   | `Result<(), Error>`                    | Revoke the settler role. Emits `rmsettlr`.                                                                                                                                                                                                                                                               |
| `is_settler(address)`                                                        | —                                                        | `address: Address`                                                                                                                                                                                                                                   | `bool`                                 | Whether `address` currently holds the settler role.                                                                                                                                                                                                                                                      |
| `set_paused(admin, paused)`                                                  | `admin`                                                  | `admin: Address`; `paused: bool`                                                                                                                                                                                                                     | `Result<(), Error>`                    | Set or clear the emergency pause on all mutations. Emits `pause`.                                                                                                                                                                                                                                        |
| `set_paused_until(admin, pause_until)`                                      | `admin`                                                  | `admin: Address`; `pause_until: u64` — absolute Unix ledger timestamp in seconds                                                                                                                                                                    | `Result<(), Error>`                    | Schedule a pause that automatically resumes at the deadline. Emits `pause` and `pause_until`.                                                                                                                                                                                                            |
| `enable_governance(config)` | `admin` | `config: GovernanceConfig` — `threshold`, `signers`, `proposal_ttl_ledgers` | `Result<(), Error>` | Turn on M-of-N governance (#416). Gated admin actions then require a proposal. Emits `gcfg`. |
| `governance_config()` | `—` | — | `Option<GovernanceConfig>` | The active governance config, or `None` when disabled. |
| `get_admin_proposal(proposal_id)` | `—` | `proposal_id: u64` | `Option<AdminProposal>` | Look up a governance proposal. |
| `propose_admin_action(proposer, action)` | `governance signer` | `proposer: Address`; `action: AdminAction` | `Result<u64, Error>` | Open a proposal; the proposer's approval is recorded. Emits `gprop`. |
| `approve_admin_action(signer, proposal_id)` | `governance signer` | `signer: Address`; `proposal_id: u64` | `Result<(), Error>` | Approve an open proposal once per signer. Emits `gappr`. |
| `revoke_approval(signer, proposal_id)` | `governance signer` | `signer: Address`; `proposal_id: u64` | `Result<(), Error>` | Withdraw the signer's approval from an open proposal. Emits `grevk`. |
| `execute_admin_action(caller, proposal_id)` | `governance signer` | `caller: Address`; `proposal_id: u64` | `Result<(), Error>` | Apply a proposal once valid approvals reach the threshold. Rejects expired or executed proposals. Emits `gexec`. |
| `upgrade_wasm(admin, wasm_hash)` | `admin` | `admin: Address`; `wasm_hash: BytesN<32>` | `Result<(), Error>` | Replace the contract WASM. Admin-gated; with governance enabled it must run through a proposal. Emits `upgrade`. |
| `is_paused()`                                                                | —                                                        | —                                                                                                                                                                                                                                                    | `bool`                                 | Whether the registry is currently paused.                                                                                                                                                                                                                                                                |
| `pause_until()`                                                               | —                                                        | —                                                                                                                                                                                                                                                    | `Option<u64>`                          | The active scheduled pause deadline, if one exists.                                                                                                                                                                                                                                                      |
| `set_payments_paused(admin, paused)`                                         | `admin`                                                  | `admin: Address`; `paused: bool`                                                                                                                                                                                                                     | `Result<(), Error>`                    | Set or clear the payment-scope emergency pause. Blocks payment, refund, anchor, and lease-write methods only; catalog management stays available. Emits `paypause`.                                                                                                                                       |
| `is_payments_paused()`                                                       | —                                                        | —                                                                                                                                                                                                                                                    | `bool`                                 | Whether the payment scope is currently paused. Independent of `is_paused()`.                                                                                                                                                                                                                             |
| `initialize_network(network_id)`                                             | —                                                        | `network_id: BytesN<32>`                                                                                                                                                                                                                             | `Result<(), Error>`                    | Pin the contract to one network passphrase digest. One-shot.                                                                                                                                                                                                                                             |
| `network_id()`                                                               | —                                                        | —                                                                                                                                                                                                                                                    | `Result<BytesN<32>, Error>`            | The configured network id. Errors `NetworkNotInitialized` if unset.                                                                                                                                                                                                                                      |
| `add_supported_asset(admin, asset)` | `admin` | `admin: Address`; `asset: Address` — Stellar Asset Contract | `Result<(), Error>` | Add an asset to the payment allowlist. Errors `AssetAlreadySupported` for duplicates and `AssetListFull` above `MAX_SUPPORTED_ASSETS` (16). |
| `remove_supported_asset(admin, asset)` | `admin` | `admin: Address`; `asset: Address` | `Result<(), Error>` | Remove an asset from the allowlist. Errors `AssetNotSupported` if it is not listed. Resources configured for it keep their setting, but new payments and leases in that asset are rejected until it is re-added. |
| `list_supported_assets()` | — | — | `Vec<Address>` | Return the payment allowlist in insertion order. The default USDC path is not listed. |
| `set_resource_asset(creator, resource_id, asset)` | `creator` | `creator: Address`; `resource_id: String`; `asset: Option<Address>` — must be allowlisted, `None` restores default USDC | `Result<(), Error>` | Configure the settlement asset for a resource. Tombstoned resources are immutable. |
| `get_resource_asset(resource_id)` | — | `resource_id: String` | `Result<Option<Address>, Error>` | Read a resource's settlement asset. `None` means default USDC, including every resource registered before the allowlist existed. |
| `record_payment_with_asset(settler, receipt_id, resource_id, payer, amount, tx_hash, asset)` | `settler` + `payer` | As `record_payment`, plus `asset: Option<Address>` | `Result<(), Error>` | Record a payment in an explicit asset. Validates the asset (allowlisted and equal to the resource's configured asset) before writing; stores the asset on the receipt. `None` is the default USDC path. |
| `buy_lease_with_asset(holder, resource_id, tier, amount, tx_hash, asset)` | `holder` | As `buy_lease`, plus `asset: Option<Address>` | `Result<Lease, Error>` | Validates the asset with the same rules as `record_payment_with_asset`, then delegates to `buy_lease`. The lease record does not persist the asset. |
| `get_claimable_balance(recipient, asset)` | — | `recipient: Address`; `asset: Option<Address>` (`None` = default USDC) | `i128` | Return the pull-claimable balance for `(recipient, asset)`, or `0`. Balances accrue when `settle_payment` runs: the creator gets the creator remainder, the royalty recipient gets the royalty, and the global fee recipient gets the recipient fee. A burn or charity destination fee is not claimable. |
| `claim_balance(recipient, asset, amount)` | `recipient` | `recipient: Address`; `asset: Option<Address>`; `amount: i128` — `> 0` | `Result<i128, Error>` | Debit `amount` from the caller's claimable balance and return the remaining balance. Errors `InvalidPaymentAmount` for `amount <= 0` and `InsufficientClaimable` when the balance is too low. The registry holds no funds, so this debits the ledger and the payout is made by the settlement system. Emits `claimed`. |
| `registry_ttl_limits()` | — | — | `TtlLimits { max_ttl, max_batch }` | Read the network's maximum entry TTL and the registry's TTL batch cap, so a keeper can choose valid bounds. |
| `extend_resources_ttl_many(ids, threshold, extend_to)` | — | `ids: Vec<String>` (max `MAX_TTL_BATCH` = 20); `threshold: u32`; `extend_to: u32` | `Result<Vec<TtlExtendResult>, Error>` | Permissionless keeper batch. Extends each resource and its metadata pointers, and reports `extended` per id. Missing and tombstoned ids are skipped, not errors. Errors `EmptyTtlBatch`, `BatchTooLarge`, `InvalidTtlBounds`. |
| `extend_registry_instance_ttl(threshold, extend_to)` | — | `threshold: u32`; `extend_to: u32` | `Result<(), Error>` | Permissionless. Extends instance storage, which holds the global counters and configuration. Errors `InvalidTtlBounds`. |
| `extend_index_ttl_range(start, limit, threshold, extend_to)` | — | `start: u32`; `limit: u32` (max 20, `> 0`); `threshold: u32`; `extend_to: u32` | `Result<u32, Error>` | Permissionless. Extends global index slots `start .. start + limit`, clamped to `count`, and returns how many were extended. Page through the index with repeated calls. |
| `propose_wasm_upgrade(admin, wasm_hash)`                                     | `admin`                                                  | `admin: Address`; `wasm_hash: BytesN<32>` — SHA-256 hash of the new WASM bytecode                                                                                                                                                                   | `Result<(), Error>`                    | Propose a timelocked WASM upgrade. Stores a `PendingWasmUpgrade` with `executable_at = current_ledger + WASM_UPGRADE_MIN_DELAY_LEDGERS` (~24 h). Replaces any existing proposal. Emits `upgprop`.                                                                                                        |
| `cancel_wasm_upgrade(canceller)`                                             | `admin` or `recovery_admin`                              | `canceller: Address`                                                                                                                                                                                                                                 | `Result<(), Error>`                    | Cancel the pending WASM upgrade. Either admin or recovery_admin may cancel at any time. Clears the pending proposal and emits `upgcancel`. Errors `NoUpgradePending` when no proposal exists, `Unauthorized` for anyone else.                                                                              |
| `execute_wasm_upgrade(admin, emergency)`                                     | `admin` (dual-admin for emergency bypass)                | `admin: Address`; `emergency: bool`                                                                                                                                                                                                                 | `Result<(), Error>`                    | Execute the pending upgrade. Normal path (`emergency = false`): reverts with `UpgradeTimelockActive` before `executable_at`. Emergency path (`emergency = true`): requires both admin and recovery_admin auth, skipping the timelock. Clears the proposal, emits `upgexec`, then calls `update_current_contract_wasm`. Errors `NoUpgradePending`, `UpgradeTimelockActive`, or `RecoveryAdminNotSet`. |
| `pending_wasm_upgrade()`                                                     | —                                                        | —                                                                                                                                                                                                                                                    | `Option<PendingWasmUpgrade>`           | Return the current pending upgrade proposal (`wasm_hash`, `proposed_at`, `executable_at`, `proposer`), or `None` if no proposal is pending.                                                                                                                                                              |

#### Refund flow

Payment receipts are settled separately from refunds. When a payment settles,
the registry snapshots the current refund window (one day by default) as an
exclusive ledger deadline. The admin can configure a window from 1 ledger to
`MAX_REFUND_WINDOW_LEDGERS` (29 days, leaving a storage-TTL buffer); the change
applies only to future settlements.

After sending USDC back to the buyer outside this non-custodial registry, the
creator who received that payment records the transfer with
`record_creator_refund`, even if the resource has since changed owners. The
recipient must equal the original payment payer, and partial refunds are allowed
as long as their cumulative amount does not exceed the settled payment.
`record_admin_refund` lets the current admin record an override after the
deadline or without creator authorization, but cannot change the recipient or
exceed the original amount.

These methods store the supplied refund transaction hash and emit `refund` for
indexers; they do not custody USDC or verify the hash's transfer contents. The
caller must submit the record only after the external transfer is complete.
This follows the ADR's direct-payment model, where refunds are separate
transactions rather than contract-held escrow.


### Roles

Three roles sit alongside the per-resource `creator` and the pre-existing admin:

- **admin** — set via `nominate_new_admin` (see above). Can grant/revoke or rotate the verifier role (`add_verifier`/`remove_verifier`/`rotate_verifier`), repair the pagination index (`repair_index`, or `repair_index_chunk` for a bounded resumable rebuild) or tag index (`repair_tag_index`), set the registry fee config (`set_fee_config`), configure refund windows, and record admin-override refunds. Cannot mutate any resource's price, metadata, listing, tags, or ownership.
- **verifier** — zero or more addresses granted by the admin. Can call `set_verification_status` and `anchor_purchase_receipt`. Cannot touch price, metadata, listing, tags, ownership, or the admin/verifier role list itself.

### Role management flows

This section documents the end-to-end lifecycle for each role, including edge
cases and error paths. All flows are covered by tests in `src/test.rs`.

#### Admin bootstrap

The very first call to `nominate_new_admin` bootstraps the admin directly:

```
Caller (new_admin) ──nominate_new_admin(A)──► Admin = A
```

- **Auth**: `new_admin` must authorize the call (`require_auth`).
- **Event**: `setadmin` with `new_admin`.
- **No accept step** — the caller becomes admin immediately.
- **Replay protection**: once `DataKey::Admin` is set, the bootstrap branch is permanently closed. Any subsequent `nominate_new_admin` requires the *stored* admin's authorization (an unauthenticated attacker is rejected by Soroban auth), replaying with the current admin fails with `SameAdmin`, and replaying `bootstrap_dual_admin` fails with `AdminAlreadySet` — leaving the stored admin, recovery admin, pending nomination, and all granted verifier/settler/moderator roles unchanged.

#### Admin transfer (two-step rotation)

Once an admin exists, all subsequent nominations follow a two-step protocol:

```
Admin ──nominate_new_admin(B)──► PendingAdmin = B  (ledger N)
B      ──accept_admin(B)──────► Admin = B, PendingAdmin cleared  (ledger ≥ N + ADMIN_NOMINATION_MIN_GAP)
```

- **Step 1 (nominate)**: Only the current admin may call. Emits `nomadmin`. Errors
  `SameAdmin` if `B` is already the current admin. Errors `PendingAdminAlreadySet`
  if a previous nomination is still pending (no overlapping nominations).
- **Step 2 (accept)**: Only the pending admin may call. Must be submitted at least
  `ADMIN_NOMINATION_MIN_GAP` ledgers (~1 day) after step 1 — this prevents a
  single compromised admin from batching both steps atomically. Errors
  `AdminNominationExpired` if the gap has not yet elapsed or the nomination has
  expired. Errors `PendingAdminNotSet` if the caller does not match the pending
  nomination.

#### Optional dual-key bootstrap

Deployments that need recovery if the sole admin key is lost can bootstrap
with two keys instead of `nominate_new_admin`:

```
Admin + Recovery ──bootstrap_dual_admin(A, R)──► Admin = A, RecoveryAdmin = R
Recovery         ──recover_admin(B)────────────► Admin = B (pending nomination cleared)
```

- Both keys must authorize the bootstrap (2-of-2) and must differ (`SameAdmin`). Only valid before any
  admin is set (`AdminAlreadySet`).
- Role separation stays enforced after bootstrap: `nominate_new_admin` rejects the active
  `recovery_admin` (`SameAdmin`), and `set_recovery_admin` rejects a live `pending_admin` (`SameAdmin`).
- `recover_admin` transfers admin authority immediately (even while paused) and clears all pending
  nomination state (`PendingAdmin`, `PendingAdminExpiry`, `PendingAdminNominatedAt`).
- The admin can later change or clear the recovery key with
  `set_recovery_admin`. Emits `setrecov`; recovery emits `recover` (see `docs/admin-recovery-target-rules.md`).

#### Verifier grant and revoke

Admins control the verifier list:

```
Admin ──add_verifier(V)────► Verifier(V) = true
Admin ──remove_verifier(V)─► Verifier(V) = false
```

- **Auth**: Only the admin may call. Errors `AdminNotSet` if no admin exists.
- **Events**: `addverif` / `rmverif`.
- Multiple verifiers may be active simultaneously.
- `is_verifier(address)` is a public read-only query; no auth required.

#### Verifier key rotation

When a verifier key is compromised, the admin should use one auditable call
instead of an untracked remove-then-add pair:

```
Admin ──rotate_verifier(old_verifier, new_verifier)──► old = false, new = true
```

- **Auth**: Only the current admin may call it, using the same authorization
  check as `add_verifier` and `remove_verifier`; a non-admin caller is rejected
  before any state changes. `AdminNotSet` is returned if no admin exists.
- **Validation**: The old verifier must currently be registered (`NotFound`),
  and the new verifier must be different and unregistered (`AlreadyRegistered`).
  All checks run before either role is changed.
- **Events**: A successful rotation emits `rmverif`, `addverif`, and `verrot`.
  The `verrot` payload is `VerifierRotation { old_verifier, new_verifier,
  ledger }`, where `ledger` is the on-chain ledger sequence.
- **Atomicity**: Soroban commits both role changes and the audit event together;
  any failed validation or authorization reverts the whole call, leaving no
  partial verifier-set change. Routine independent `add_verifier` and
  `remove_verifier` calls remain available but do not emit `verrot`.

#### Verification status update

A verifier transitions a resource's on-chain verification status:

```
Verifier --set_verification_status(id, V, status, attestation_hash)--> Resource.verified = status
```

- **Auth**: The verifier address must authorize.
- **Allowed transitions**: `Pending→Verified`, `Pending→Rejected`,
  `Verified→Rejected`, `Rejected→Verified`, and `Verified→Revoked` / `Rejected→Revoked` via `revoke_attestation`.
- **Attestation revocation**: An authorized verifier can revoke an obsolete attestation using `revoke_attestation(id, verifier, reason_hash)`. This sets status to `Revoked`, saves a bounded public reason hash (`DataKey::AttestationReasonHash(id)`, max 64 bytes), preserves prior history in `VerifierHistory`, and emits `attrevk`. Unauthorized callers error `NotVerifier`, and invalid transition attempts (e.g. revoking an already revoked or non-attested resource) error `InvalidVerificationTransition`.
- **Attestation hashes**: Stored values are version-tagged as
  `algorithm:digest`. Untagged digests are accepted for compatibility and
  stored as `sha256:<digest>`; explicitly tagged values such as
  `poseidon:<digest>` are preserved.
- **Disallowed**: self-transitions, reverting to `Pending`.
- **Errors**: `NotVerifier` (caller has no verifier role or role was revoked),
  `InvalidVerificationTransition`.
- **Event**: `verify` with `(old_status, new_status, attestation_hash)`, and `attrevk` with `(verifier, reason_hash)`.

#### Complete flow example

```
1. nominate_new_admin(A)          → Admin = A          (bootstrap)
2. add_verifier(V1)               → V1 is verifier
3. add_verifier(V2)               → V2 is verifier
4. register(creator, "abc", ...)  → Resource "abc", status = Pending
5. V1 set_verification_status("abc", V1, Verified)
                                  → Resource "abc", status = Verified
6. remove_verifier(V1)            → V1 is no longer verifier
7. V1 set_verification_status("abc", V1, Rejected)  → Err(NotVerifier)
8. nominate_new_admin(B)          → PendingAdmin = B
9. B accept_admin(B)              → Admin = B
10. B remove_verifier(V2)         → V2 is no longer verifier
```

### Verifier status query pagination design

The on-chain registry provides paginated verification reads for both catalog
filtering (`list_by_verification_status`) and per-verifier audit history
(`get_verifier_status_history`), plus verifier role membership
(`list_role_members(RoleKind::Verifier, ...)`). See
[`docs/verifier-status-pagination-design.md`](../docs/verifier-status-pagination-design.md)
for the complete specification.

#### Interface

```rust
/// Paginated list of resources whose `verified` field matches `status`.
pub fn list_by_verification_status(
    env: Env,
    status: VerificationStatus,
    cursor: u32,
    limit: u32,
) -> CatalogPage
```

- **status**: `Pending`, `Verified`, `Rejected`, or `Revoked`.
- **cursor**: 0-based global catalog index (same semantics as `list_page`).
- **limit**: page size, capped at `LIST_PAGE_CAP` (20).
- **Returns**: `CatalogPage { items, next_cursor }`.

#### Design rationale

1. **Mirrors existing pagination pattern** — delegates to the shared
   `scan_catalog` helper used by `list_listed_page` and
   `list_by_dispute_status_page`, so clients use one consistent cursor/limit
   contract.
2. **No new storage** — the filter is applied at read time over the append-only
   `Index(0..Count)` slots. Each scanned index and resource entry has its TTL
   bumped, and slot-based cursors never skip or repeat entries when a resource's
   status changes between pages.
3. **If scale demands it** — an internal secondary index under `AuxKey` can be
   introduced later without changing the public ABI or `CatalogPage` return type.
4. **Four-valued filter + per-verifier audit log** — `Pending` powers verifier
   review queues; `Verified`, `Rejected`, and `Revoked` support provenance and
   revocation sweeps; `get_verifier_status_history(verifier, cursor, limit)`
   pages a verifier's own chronological status changes (`VerifierStatusPage`).

#### Implementation notes

- The method iterates the insertion-order index (from `cursor`) and collects
  up to `limit` resources whose `verified` field matches `status`.
- Resources are filtered out of the count — `next_cursor` always reflects the
  absolute catalog position, so successive pages resume correctly.
- No new events are emitted; this is a read-only query.

#### Client usage

```typescript
// Fetch the first page of Pending resources for a review queue.
const page = await client.list_by_verification_status(
  VerificationStatus.Pending,
  0, // cursor
  20, // limit
);

// Fetch next page.
if (page.next_cursor !== null) {
  const next = await client.list_by_verification_status(
    VerificationStatus.Pending,
    page.next_cursor,
    20,
  );
}
```

### Error codes

| Code | Error                           | Description                                                                             |
| ---- | ------------------------------- | --------------------------------------------------------------------------------------- |
| `1` | `AlreadyRegistered` | A resource with the given `id` or the target verifier already exists, or the holder already has a pending or unexpired active lease on the resource (`buy_lease` / `record_lease`). |
| `2`  | `NotFound`                      | No resource (or terms hash, receipt, or old verifier) matches the given key.            |
| `3`  | `InvalidPrice`                  | Price is `<= 0`, exceeds `MAX_PRICE`, or is not strictly greater than the combined active `platform_fee_bps + royalty_bps` (creator-share invariant). |
| `4`  | `MetadataTooLong`               | Metadata pointer exceeds `MAX_METADATA_POINTER_LEN` (512 bytes).                        |
| `5`  | `InvalidTag`                    | Tag validation failed (too many tags, empty/overlong tag, or duplicate normalized tag). |
| `6`  | `Unauthorized`                  | Caller is unauthorized, including a refund recipient mismatch.                           |
| `7`  | `PendingAdminNotSet`            | No pending admin is set, or caller does not match the pending admin.                    |
| `8`  | `PendingAdminAlreadySet`        | A pending admin nomination is already active.                                           |
| `9`  | `SameAdmin`                     | Nominated new admin is already the current contract admin.                              |
| `10` | `TermsHashTooLong`              | Terms hash exceeds `MAX_TERMS_HASH_LEN` (64 bytes).                                     |
| `11` | `InvalidResourceId`             | Resource id is empty or exceeds 24 bytes.                                               |
| `12` | `InvalidMetadataPointer`        | Metadata pointer does not start with a supported prefix.                                |
| `13` | `EmptyMetadata`                 | Metadata pointer is empty.                                                              |
| `14` | `AlreadyOwner`                  | Proposed/target new owner is already the current owner.                                 |
| `15` | `NoPendingTransfer`             | No pending transfer exists for this resource.                                           |
| `16` | `ReservedId`                    | Resource id collides with a reserved word (e.g. `admin`, `registry`).                   |
| `17` | `PriceExceedsMax`               | Price exceeds `MAX_PRICE`.                                                              |
| `18` | `AdminNotSet`                   | No admin has been set yet (`nominate_new_admin` never called), including verifier role operations. |
| `19` | `NotVerifier`                   | Caller does not hold the verifier role.                                                 |
| `20` | `InvalidVerificationTransition` | Verification status transition is not allowed (self-transition or revert to `Pending`). |
| `21` | `AlreadyFrozen`                 | `freeze_metadata` was already called on this resource.                                  |
| `22` | `MetadataFrozen`                | `update_metadata` rejected because the metadata pointer is frozen.                      |
| `23` | `DuplicateInRepair`             | `repair_index` or `repair_index_chunk` received a duplicate id in the supplied list.                            |
| `24` | `InvalidTxHash`                 | A payment or refund `tx_hash` is empty or exceeds `MAX_TX_HASH_LEN` (128 bytes).         |
| `25` | `InvalidPaymentAmount`          | A payment or refund `amount` is `<= 0`, or a refund window is outside its allowed bounds. |
| `26` | `NotModerator`                  | Caller does not hold the moderator role.                                                |
| `27` | `AlreadyFlagged`                | Resource is already flagged as disputed.                                                |
| `28` | `NotFlagged`                    | Resource is not currently flagged as disputed.                                          |
| `29` | `InvalidLifecycleTransition`    | The requested lifecycle transition is not allowed from the current state.               |
| `30` | `ResourceNotMutable` | A frozen, disputed, or tombstoned resource cannot be changed by its creator, and a resource that is not `Listed` (delisted, frozen, disputed, or tombstoned) cannot accept a payment (`record_payment`) or a lease (`buy_lease` / `record_lease`). |
| `31` | `NetworkAlreadyInitialized`     | Network identifier has already been initialized for this contract instance.             |
| `32` | `NetworkIdMismatch`             | Invocation network identifier does not match configured network ID.                     |
| `33` | `NetworkNotInitialized`         | Network identifier has not been initialized.                                            |
| `34` | `FeeBpsTooHigh`                 | A fee or fee-destination basis-point value exceeds its configured ceiling.              |
| `35` | `TotalFeeTooHigh`               | The combined fee policy or fee-destination split is invalid.                             |
| `36` | `CountOverflow`                 | The global resource count would overflow `u32`.                                         |
| `37` | `BatchTooLarge`                 | `get_many` or `get_owner_many` received more than 20 ids, or `repair_index_chunk` received more than `REPAIR_INDEX_CHUNK_CAP` (50) ids. |
| `38` | `DuplicateReceipt`              | A purchase receipt is already anchored for `(resource_id, buyer)`.                      |
| `39` | `FlagReasonHashTooLong`         | `reason_hash` in `set_flag_reason_hash` exceeds `MAX_FLAG_REASON_HASH_LEN` (64 bytes).  |
| `40` | `ContractPaused`                | A state-changing method was called while the registry is paused.                        |
| `41` | `NotSettler`                    | Caller does not hold the settler role.                                                  |
| `42` | `ReceiptAlreadyExists`          | A payment or refund receipt is already stored for the supplied id.                       |
| `43` | `InvalidPaymentTransition`      | Payment is not settled, its creator refund deadline expired, or a payment state transition is not allowed. |
| `44` | `InvalidReceiptId`              | `receipt_id` is empty or exceeds `MAX_RECEIPT_ID_LEN` (64 bytes).                       |
| `45` | `ContentHashTooLong`            | `content_hash` exceeds `MAX_CONTENT_HASH_LEN` (128 bytes).                              |
| `46` | `AttestationHashTooLong`        | `attestation_hash` exceeds `MAX_ATTESTATION_HASH_LEN` (64 bytes).                       |
| `47` | `PaymentAmountMismatch`         | Payment amount differs from resource price or cumulative refunds exceed the original payment. |
| `48` | `DuplicateTxHash`               | A payment or refund receipt already uses the supplied transaction hash (`tx_hash`).      |
| `49` | `FeeConfigNotSet`               | `set_fee_recipient` or `set_fee_destination` was called before any fee config was set via `set_fee_config`. |
| `50` | `AdminNominationExpired`        | The pending admin nomination is missing or has expired.                                   |
| `51` | `InvalidMetadataPointers` | `set_metadata_pointers` got an empty, oversized, or duplicate list, or an out-of-range `primary`. |
| `52` | `AdminAlreadySet` | `bootstrap_dual_admin` was called after an admin was already set. |
| `53` | `RecoveryAdminNotSet` | `recover_admin` was called but no recovery admin is configured. |
| `54` | `InvalidRepairCursor` | `repair_index_chunk` received a cursor past the current `Count`, which would claim index slots the repair never wrote. |
| `55` | `BuyerNotAllowlisted` | The resource uses `AccessPolicy::Allowlist` and the buyer (or lease holder) has not been granted access via `grant_buyer_access`. Returned by `record_payment`, `record_payment_idempotent`, `buy_lease`, `renew_lease`, and `record_lease`. |
| `56` | `InvalidSubscriptionPlan` | `set_subscription_plan` received a `period_secs` outside `1..=MAX_SUBSCRIPTION_PERIOD_SECS`, a `price_per_period` outside `(0, MAX_PRICE]`, or a `grace_secs` greater than `period_secs`. |
| `57` | `SubscriptionPlanInactive` | `subscribe` or `extend_subscription` was called on a resource with no subscription plan, or with a disabled one. Existing subscriptions are unaffected. |
| `58` | `SubscriptionOverflow` | Adding the plan's `period_secs` to the subscription start overflowed `u64`. |
| `55` | `PermitExpired` | `register_with_permit` was called after the permit's `deadline` (ledger timestamp). |
| `56` | `InvalidPermitNonce` | `register_with_permit` nonce does not match the creator's current `get_permit_nonce` value (replayed or stale permit). |
| `57` | `PermitSignerMismatch` | `creator_public_key` does not match the Ed25519 key backing the `creator` account address. |
| `58` | `EscrowHeld` | `settle_payment` was called while the receipt is under an active dispute hold placed by `open_dispute`. The hold clears when the dispute is resolved in the creator's favour, when a buyer refund is recorded, or when it expires. |
| `59` | `InvalidFeeTiers` | `set_fee_tiers` rejected the table: more than 5 entries, a negative or non-ascending `min_volume` (duplicates included), a `fee_bps` that rises between tiers, or a `fee_bps` above `MAX_FEE_BPS` or the base `platform_fee_bps`. |
| `60` | `InvalidBundle` | `create_bundle` or `update_bundle_price` rejected the bundle: no members, more than 10, duplicate ids, a resource the creator does not own, or a resource that is not `Listed`. |
| `61` | `BundleNotPurchasable` | `record_bundle_payment` was called for a delisted bundle, or a member is no longer `Listed` and owned by the bundle's creator (tombstoned, frozen, disputed, delisted, or transferred). |
| `55` | `AssetNotSupported` | A payment or lease named an asset not on the allowlist, or `remove_supported_asset` targeted an unlisted asset. |
| `56` | `AssetAlreadySupported` | `add_supported_asset` was called for an asset already on the allowlist. |
| `57` | `AssetListFull` | `add_supported_asset` would exceed `MAX_SUPPORTED_ASSETS`. |
| `58` | `AssetMismatch` | The asset supplied to a payment or lease does not match the resource's configured asset. |
| `59` | `InsufficientClaimable` | `claim_balance` asked for more than the recipient's accrued balance for that asset. |
| `60` | `ArithmeticOverflow` | A checked addition on a claimable balance overflowed `i128`. |
| `61` | `ReentrantCall` | A guarded payment, refund, or lease entry point (`settle_payment`, `record_creator_refund`, `buy_lease`) was re-entered while its reentrancy lock was held. |
| `62` | `EmptyTtlBatch` | A TTL batch call was given an empty id list, or `extend_index_ttl_range` was given `limit = 0`. |
| `63` | `InvalidTtlBounds` | TTL bounds are invalid: `threshold > extend_to`, `extend_to` is zero, or `extend_to` exceeds the network maximum TTL. |
| `55` | `GovernanceNotEnabled` | A governance call was made while M-of-N governance is disabled. |
| `56` | `GovernanceAlreadyEnabled` | `enable_governance` was called while governance is already enabled. |
| `57` | `InvalidGovernanceConfig` | The governance config has a bad threshold, too many or duplicate signers, or an invalid proposal TTL. |
| `58` | `NotGovernanceSigner` | The caller is not a current governance signer. |
| `59` | `ProposalNotFound` | No admin proposal exists with the supplied id. |
| `60` | `ProposalExpired` | The admin proposal reached its expiry ledger before execution. |
| `61` | `ProposalAlreadyExecuted` | The admin proposal was already executed. |
| `62` | `DuplicateApproval` | The signer has already approved this admin proposal. |
| `63` | `ApprovalNotFound` | The signer has no approval on this admin proposal to revoke. |
| `64` | `ThresholdNotMet` | The admin proposal has fewer valid approvals than the governance threshold. |
| `65` | `MultisigRequired` | A gated admin action was called directly while governance is enabled; use `propose_admin_action`. |
| `55` | `UpgradeTimelockActive` | `execute_wasm_upgrade` was called before `executable_at` has been reached; wait for the timelock window to pass. |
| `56` | `NoUpgradePending` | `cancel_wasm_upgrade` or `execute_wasm_upgrade` was called but no upgrade proposal is currently pending. |

#### Error budget

An error enum embedded in a contract's exported spec is capped at 50 cases
(`ScSpecUdtErrorEnumV0.cases` is `VecM<_, 50>`). This crate compiles its error
enum with `#[contracterror(export = false)]`, which keeps the enum out of the
embedded spec, so that XDR cap does not apply here — but retiring an allocated
code is still a breaking change for anything matching on it, and every new
variant grows the WASM.

Prefer planning new validation around an existing code where the semantics
genuinely fit, or a behavior that needs no new code (a documented no-op, or
folding the case into a broader existing error), over growing the enum.

### Resource ID format and reserved words

A resource `id` is a short, URL-safe string chosen at registration time. It is
permanent — the same id cannot be reused even after a resource is tombstoned.

**Format rules** (checked by `validate_resource_id`):

- Length: 1 – `MAX_RESOURCE_ID_LEN` (24) bytes (inclusive).
- Allowed characters: ASCII lowercase letters (`a–z`) and ASCII digits (`0–9`).
  Uppercase letters, hyphens, underscores, dots, and all other bytes are
  rejected with `InvalidResourceId`.
- The cuid2 generator (used by the server and MCP layer) produces ids that
  always satisfy these rules.

**Reserved words** (checked by `is_reserved_id`, case-insensitive):

| Reserved word | Reason                                                |
| ------------- | ----------------------------------------------------- |
| `admin`       | Collides with the admin role and admin-endpoint path. |
| `null`        | Ambiguous null/empty sentinel in query parameters.    |
| `registry`    | Matches the contract/registry route prefix.           |
| `api`         | Reserved route prefix for the server API.             |
| `index`       | Conflicts with the root/index route.                  |
| `root`        | Reserved for potential root-level resource routing.   |
| `system`      | Reserved for internal system-level endpoints.         |

An attempt to register any of these words (in any capitalisation, e.g. `Admin`,
`NULL`, `REGISTRY`) returns `ReservedId` (error code 16).

The reserved-word check is separate from `validate_resource_id`: an id can be
well-formed (all lowercase letters/digits, within length) and still be rejected
for colliding with a reserved word. Client code must handle both errors.

### Events

All events use the topic `(symbol, id)` for resource-scoped actions, or
`(symbol,)` (or `(symbol, address)`) for account-scoped actions (admin, terms).
This table is the canonical, human-readable mirror of `EVENT_SCHEMA` in
`src/lib.rs` — the `event_schema_matches_documented_readme_table` and
`full_workflow_emits_exactly_the_documented_events` tests in `src/test.rs` fail
if this table and `EVENT_SCHEMA` (or the contract's actual emissions) drift
apart, so update all three together.

| Event       | Payload                                                                                  | Triggered by                                               |
| ----------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `register`  | `Resource` (full resource record)                                                        | `register()` succeeds                                      |
| `regmemo`   | `memo_hash: BytesN<32>`                                                                  | `register_with_memo()` succeeds with a memo hash           |
| `regpermt`  | `PermitRegistered { creator, relayer, nonce }`                                           | `register_with_permit()` succeeds (follows `register`)     |
| `escrowhld` | `EscrowHeldEvent { payment_id, resource_id, held_until }`                                 | `open_dispute()` places a hold on an escrowed payment within the refund window |
| `escrowrel` | `EscrowReleasedEvent { payment_id, resource_id, outcome }` (`outcome`: `CreatorReleased`, `BuyerRefunded`, or `TimedOut`) | `resolve_dispute()` to `Listed` or `record_*_refund()` on a held payment, or `settle_payment()` clears an expired hold |
| `setftier`  | `Vec<FeeTier { min_volume, fee_bps }>`                                                   | `set_fee_tiers()` succeeds                                 |
| `bundlecr`  | `Bundle { bundle_id, creator, resource_ids, price, listed, created_at, updated_at }` | `create_bundle()` succeeds |
| `bundleupd` | `Bundle { bundle_id, creator, resource_ids, price, listed, created_at, updated_at }` | `update_bundle_price()` succeeds |
| `bundledl`  | `Bundle { bundle_id, creator, resource_ids, price, listed, created_at, updated_at }` | `delist_bundle()` succeeds |
| `bundlepay` | `BundlePayment { receipt_id, bundle_id, payer, creator, resource_ids, amount, tx_hash, split, recorded_at }` | `record_bundle_payment()` succeeds |
| `setprice`  | `PriceUpdated { id, old_price, new_price, updater }`                                     | `set_price()` succeeds                                     |
| `updmeta`   | `MetadataUpdateEvent { id, old_metadata, new_metadata }`                                 | `update_metadata()` succeeds                               |
| `settags`   | `(prev_tags: Vec<String>, next_tags: Vec<String>)`                                       | `set_tags()` succeeds                                      |
| `setroyal`  | `(old_recipient: Option<Address>, new_recipient: Option<Address>)`                       | `set_royalty_recipient()` succeeds                         |
| `transfer`  | `(previous_owner: Address, new_owner: Address)`                                          | `transfer_ownership()` or `accept_transfer()` succeeds     |
| `propose`   | `(owner: Address, proposed: Address)`                                                    | `propose_transfer()` succeeds                              |
| `cancel`    | `owner: Address`                                                                         | `cancel_transfer()` succeeds                               |
| `setlisted` | `(old_listed: bool, new_listed: bool)`                                                   | `set_listed()` (and `delist()`) succeeds                   |
| `emdelist` | `EmergencyDelistEvent { id, admin, reason }`                                             | `emergency_delist()` succeeds                             |
| `setterms`  | `terms_hash: String`                                                                     | `set_terms_hash()` succeeds                                |
| `setregt`   | `terms_hash: String`                                                                     | `set_registry_terms_hash()` succeeds                       |
| `setadmin`  | `RoleRotation { actor, previous, replacement }`                                          | First `nominate_new_admin()` or `bootstrap_dual_admin()` succeeds |
| `setrecov`  | `RoleRotation { actor, previous, replacement }`                                          | `bootstrap_dual_admin()` or `set_recovery_admin()` succeeds |
| `recover`   | `RoleRotation { actor, previous, replacement }`                                          | `recover_admin()` succeeds |
| `setptrs` | `MetadataPointers { pointers, primary }` (topic carries resource id) | `set_metadata_pointers()` succeeds |
| `nomadmin`  | `RoleRotation { actor, previous, replacement }`                                          | A subsequent `nominate_new_admin()` call succeeds          |
| `accadmin`  | `RoleRotation { actor, previous, replacement }`                                          | `accept_admin()` succeeds                                  |
| `nomcancel` | `cancelled_nominee: Address` | `cancel_admin_nomination()` succeeds |
| `netinit`   | `network_id: BytesN<32>`                                                                 | `initialize_network()` succeeds                            |
| `freeze`    | `()`                                                                                     | `freeze_metadata()` succeeds                               |
| `verify`    | `(old_status: VerificationStatus, new_status: VerificationStatus, attestation_hash: Option<String>)` | `set_verification_status()` succeeds                       |
| `addverif` | `RoleChange { admin, target, granted: true }` (topic also carries target) | `add_verifier()` succeeds |
| `rmverif` | `RoleChange { admin, target, granted: false }` (topic also carries target) | `remove_verifier()` succeeds |
| `verrot`    | `VerifierRotation { old_verifier, new_verifier, ledger }`                               | `rotate_verifier()` succeeds                               |
| `reindex`   | `new_count: u32 (topic carries old_count: u32)`                                          | `repair_index()` succeeds, or one `repair_index_chunk()` chunk succeeds |
| `payment`   | `PaymentReceipt { receipt_id, resource_id, payer, amount, state, tx_hash, recorded_at }` | `record_payment()` succeeds                                |
| `settle`    | `PaymentReceipt { receipt_id, resource_id, payer, amount, state, tx_hash, recorded_at }` | `settle_payment()` succeeds                                |
| `addsettlr` | `RoleChange { admin, target, granted: true }` (topic also carries target) | `add_settler()` succeeds |
| `rmsettlr` | `RoleChange { admin, target, granted: false }` (topic also carries target) | `remove_settler()` succeeds |
| `pause`     | `(paused: bool, admin: Address)`                                                         | `set_paused()` succeeds (including no-op transitions)      |
| `gcfg`      | `(action: Symbol, threshold: u32, signers: u32)`                                         | `enable_governance()`, `execute_admin_action()` applying a replace or disable action |
| `gprop`     | `(proposal_id: u64, proposer: Address)`                                                  | `propose_admin_action()` succeeds |
| `gappr`     | `(proposal_id: u64, signer: Address)`                                                    | `approve_admin_action()` succeeds |
| `grevk`     | `(proposal_id: u64, signer: Address)`                                                    | `revoke_approval()` succeeds |
| `gexec`     | `(proposal_id: u64, caller: Address)`                                                    | `execute_admin_action()` reaches quorum and marks the proposal executed |
| `upgrade`   | `(admin: Address, wasm_hash: BytesN<32>)`                                                | `upgrade_wasm()` or an executed `UpgradeWasm` proposal succeeds |
| `pause_until` | `(pause_until: u64, admin: Address)`                                                   | `set_paused_until()` succeeds                              |
| `paypause`  | `(paused: bool, admin: Address)`                                                         | `set_payments_paused()` succeeds (including no-op transitions) |
| `anchor`    | `PurchaseReceiptAnchor { resource_id, buyer, receipt_hash, ledger }`                     | `anchor_purchase_receipt()` succeeds                       |
| `anchrfail` | `AnchorFailure { resource_id, buyer, receipt_hash, reason, ledger }`                     | `attempt_anchor_purchase_receipt()`, `record_anchor_failure()`, or `retry_anchor_purchase_receipt()` reports an anchor failure |
| `anchrxhst` | `AnchorAttempts { attempts, last_attempt_ledger } (topics carry resource_id and buyer)` | `attempt_anchor_purchase_receipt()` exhausts maximum retry attempts |
| `lease`     | `Lease { resource_id, holder, tier, start_ledger, expiry_ledger, amount, tx_hash, state, recorded_at }` | `buy_lease()` or `record_lease()` succeeds |
| `leasesetl` | `Lease { resource_id, holder, tier, start_ledger, expiry_ledger, amount, tx_hash, state, recorded_at }` | `settle_lease()` succeeds |
| `leaserevk` | `Lease { resource_id, holder, tier, start_ledger, expiry_ledger, amount, tx_hash, state, recorded_at }` | `revoke_lease()` succeeds |
| `leasernw`  | `Lease { resource_id, holder, tier, start_ledger, expiry_ledger, amount, tx_hash, state, recorded_at }` | `renew_lease()` succeeds |
| `accpolicy` | `AccessPolicy` (`Public` or `Allowlist`) | `set_access_policy()` succeeds |
| `alwgrant`  | `Vec<Address>` of buyers granted access | `grant_buyer_access()` succeeds |
| `alwrevoke` | `Vec<Address>` of buyers whose access was revoked | `revoke_buyer_access()` succeeds |
| `subplan` | `SubscriptionPlan { period_secs, price_per_period, grace_secs, active }` | `set_subscription_plan()` succeeds |
| `subdisbl` | `SubscriptionPlan { period_secs, price_per_period, grace_secs, active }` | `disable_subscription_plan()` succeeds |
| `subscribe` | `Subscription { resource_id, holder, expiry_timestamp, grace_secs, amount, tx_hash, recorded_at }` | `subscribe()` or `extend_subscription()` succeeds |
| `attrevk`   | `(verifier: Address, reason_hash: String)`                                               | `revoke_attestation()` succeeds                            |
| `refwin`    | `(old_window_ledgers: u32, new_window_ledgers: u32)`                                     | `set_refund_window()` succeeds                             |
| `refund`    | `RefundReceipt { refund_id, payment_receipt_id, resource_id, recipient, amount, tx_hash, initiated_by, recorded_at, admin_override, remaining_balance }` | `record_creator_refund()` or `record_admin_refund()` succeeds |
| `addmod` | `RoleChange { admin, target, granted: true }` (topic also carries target) | `add_moderator()` succeeds |
| `rmmod` | `RoleChange { admin, target, granted: false }` (topic also carries target) | `remove_moderator()` succeeds |
| `flag`      | `FlagEvent { id, moderator, reason }`                                                    | `flag_resource()` succeeds                                 |
| `unflag`    | `resource id`                                                                            | `unflag_resource()` succeeds                               |
| `flagrsn`   | `(moderator: Address, reason_hash: String)`                                              | `set_flag_reason_hash()` succeeds                          |
| `flagwin`   | `window_ledgers: u32` | `set_flag_resolution_window()` succeeds |
| `flagfrc`   | `(admin: Address, deadline: u32)` | `force_resolve_flag()` succeeds |
| `nomemo`    | `(receipt_id: String, tx_hash: String)` | `record_payment()` succeeds without a provenance memo |
| `retagidx`  | `new_count: u32`                                                                         | `repair_tag_index()` succeeds                              |
| `reactive`  | `resource id`                                                                             | `reactivate_resource()` succeeds                           |
| `setfee`    | `FeeConfigUpdated { old_config, new_config }`                                            | `set_fee_config()` or `set_fee_recipient()` succeeds       |
| `setdest`   | `FeeDestinationUpdated { old_destination, new_destination, ledger }`                    | `set_fee_destination()` succeeds                          |
| `ttlext`    | `()`                                                                                     | `extend_resource_ttl()` succeeds                           |
| `claimed`  | `(Option<Address>, i128, i128)`: `(asset, amount, remaining)` | `claim_balance()` succeeds (`topics: (claimed, recipient)`) |
| `txfrterms` | `TransferWithTermsEvent { id, previous_owner, new_owner, terms_hash, attestation_reset }` | `transfer_ownership_with_terms()` succeeds                |
| `upgprop`   | `WasmUpgradeProposed { wasm_hash, proposed_at, executable_at, proposer }`               | `propose_wasm_upgrade()` succeeds                         |
| `upgcancel` | `WasmUpgradeCancelled { wasm_hash, proposed_at, cancelled_by }`                          | `cancel_wasm_upgrade()` succeeds                          |
| `upgexec`   | `WasmUpgradeExecuted { wasm_hash, proposed_at, executed_by, executed_at }`              | `execute_wasm_upgrade()` succeeds                         |

The `setlisted` event payload is a two-element tuple `(old_listed, new_listed)` so
listeners can determine the transition direction without querying additional state:

| Transition            | `(old, new)`     |
| --------------------- | ---------------- |
| Delist (was listed)   | `(true, false)`  |
| Relist (was delisted) | `(false, true)`  |
| No-op relist          | `(true, true)`   |
| No-op delist          | `(false, false)` |

Both `set_listed(id, false)` and `delist(id)` produce an identical `setlisted`
event — `delist` is a thin convenience wrapper that calls `set_listed`.
For backwards compatibility, no-op listing calls still emit the corresponding
`setlisted` event but do not count as lifecycle transitions.

An admin emergency delist is **not** a `setlisted` event. It goes through
`emergency_delist(id, admin, reason)` and emits `emdelist` with
`EmergencyDelistEvent { id, admin, reason }`, so an indexer can tell the two
apart by topic alone and attribute the takedown to `admin` with the stated
`reason`. `reason` is free-form and is not length-validated: the caller is the
authenticated current admin, so an oversized value costs that admin their own
transaction fee rather than enabling griefing. Note that a failed
`emergency_delist` (wrong admin, resource not `Disputed`) emits nothing at all.

The `retagidx` event is the audit signal that a `repair_tag_index` run actually
performed work — its payload is the number of ids processed. An empty id list is
a no-op that emits **no** `retagidx` event, so "no event" is an unambiguous "no
repair performed" and must not be read as "the tag index is now empty".

### Resource lifecycle state machine

New resources start in `Listed`. `listed` is maintained as a compatibility
projection and is `true` only in that state. `freeze_metadata()` is independent:
it makes the metadata pointer immutable but does not change `ResourceState`.

```text
Listed <--> Delisted
  |  \       |   \
  |   \      |    \
  v    v     v     v
Frozen ----> Disputed ---> Tombstoned
  ^            |
  |            v
  +------ Listed/Delisted/Frozen
```

| Current state | Allowed next states                            | Authorized actor                                                                         |
| ------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `Listed`      | `Delisted`, `Frozen`, `Disputed`, `Tombstoned` | creator for `Delisted`/`Frozen`; admin for `Disputed`/`Tombstoned`                       |
| `Delisted`    | `Listed`, `Frozen`, `Disputed`, `Tombstoned`   | creator for `Listed`/`Frozen`; admin for `Disputed`/`Tombstoned`                         |
| `Frozen`      | `Listed`, `Disputed`, `Tombstoned`             | creator for `Listed` (via `reactivate_resource`); admin for `Disputed`/`Tombstoned`      |
| `Disputed`    | `Listed`, `Delisted`, `Frozen`, `Tombstoned`   | admin                                                                                    |
| `Tombstoned`  | none                                           | —                                                                                        |

Transition matrix:

| From \ To     | `Listed` | `Delisted` | `Frozen` | `Disputed` | `Tombstoned` |
| ------------- | -------- | ---------- | -------- | ---------- | ------------ |
| `Listed`      | no-op via `set_listed(true)` | creator | creator | admin | admin |
| `Delisted`    | creator | no-op via `set_listed(false)` | creator | admin | admin |
| `Frozen`      | creator via `reactivate_resource` | no | no | admin | admin |
| `Disputed`    | admin via `resolve_dispute` | admin via `resolve_dispute` | admin via `resolve_dispute` | no | admin |
| `Tombstoned`  | no | no | no | no | terminal |

Use `set_listed(id, true|false)` for the creator-controlled listed/delisted
transitions and `freeze_resource(id)` to enter `Frozen`. Use
`reactivate_resource(id)` to return a resource that was resolved out of a
dispute (or otherwise left inactive) back to `Listed`. The current admin uses
`open_dispute(id, admin)`, `resolve_dispute(id, admin, state)`, and
`tombstone_resource(id, admin)` for moderation transitions.

`Frozen`, `Disputed`, and `Tombstoned` resources are excluded from
`list_listed`. Tombstoning additionally purges the resource from every derived
listing index the contract can prune in bounded gas:

| Index                               | On tombstone | Effect                                                                     |
| ----------------------------------- | ------------ | -------------------------------------------------------------------------- |
| `TagIndex(tag)`                     | purged       | Drops out of `list_by_tag`/`list_by_tag_page`; empty tag entry removed; `repair_tag_index` skips tombstoned resources. |
| `CreatorResources` / `CreatorCount` | purged       | Drops out of `list_by_creator`/`list_by_creator_page`; empty creator entry removed; `creator_resource_count` decrements. |
| `ListedCount`                       | decremented  | Only when the resource was `Listed`; `listed_count` drops by one and resource drops out of `list_listed`/`list_listed_page`. |
| `CreatorListedCount`                | decremented  | Only when the resource was `Listed`; `creator_listed_count` drops by one.  |
| `PendingTransfer(id)`               | removed      | Cancels any in-flight `propose_transfer` so `accept_transfer` cannot resurrect the resource. |
| `MemoHash(id)`                      | untouched    | `get_memo_hash` keeps returning the registration memo hash for audit.      |
| `Index(u32)` / `Count`              | untouched    | `count()` stays monotonic and `list`/`list_page` remain a full audit view. |
| `Resource(id)`                      | untouched    | Still readable through `get` for audit purposes.                           |

The catalog `Index`/`Count` pair is deliberately left alone: `Count` is
monotonic by design, and locating a resource's slot in the insertion-ordered
index would cost a scan proportional to the catalog size. Use `repair_index`
(or `repair_index_chunk` to split the rebuild into bounded, resumable
transactions on large registries) if that pair ever needs rebuilding. Creator mutations to price, metadata, tags, or ownership fail with
`ResourceNotMutable` in those states. All invalid state changes, including
attempts to exit `Tombstoned` or to reactivate a `Disputed` resource before an
admin resolution, fail with `InvalidLifecycleTransition`.

The `updmeta` event carries structured data so that off-chain indexers can build
a full audit trail without querying historical ledger state:

```rust
pub struct MetadataUpdateEvent {
    pub id: String,           // the resource id
    pub old_metadata: String, // metadata pointer before the update
    pub new_metadata: String, // metadata pointer after the update
}
```

The `settags` event emits both previous and next tags, enabling indexers
to detect tag removals and reconcile state changes without requiring full history
scans.

### Stable cursors for filtered listings

`list_listed`, `list_by_dispute_status`, `list_by_creator`, and `list_by_tag`
return a bare `Vec<Resource>`, which tempts a client into computing the next
`start` as `start + items.len()`. For the filtered catalog scans that count is
wrong whenever a slot was skipped, and for any of them a state change between
two pages (a dispute flag flipping, a resource being delisted) can skip or
repeat an entry. The `*_page` variants fix the cursor domain instead:

| Listing                                       | Cursor                    | Why it is stable                                                                                                                                                                                |
| --------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_page`, `list_listed_page`, `list_by_dispute_status_page`, `list_by_verification_status` | catalog index (`u32`)     | `Index(i)` slots are append-only and never renumbered, so `next_cursor` names a slot, not a count of matches. Each slot is visited once; its state at that moment decides whether it is returned. |
| `list_by_creator_page`, `list_by_tag_page`    | `IdCursor` (id-based)     | The backing vectors shift when an entry is removed. The cursor records the last id returned; resuming re-finds it (or, if it was removed too, the first entry registered after it).              |

A flag that flips between two `list_by_dispute_status_page` calls therefore
lands the resource in at most one of them: the page whose scan reached its
slot while the flag matched. The unpaged functions keep their signatures for
existing callers; document their `start` as a catalog index, never as a match
count.

### Payments require a listed resource

`record_payment` and `record_payment_idempotent` reject a resource that is not
in the `Listed` state with `ResourceNotMutable`: a buyer must not be able to
pay for content the creator has delisted or frozen, or that an admin has put
under dispute or tombstoned. The check runs after the existence check
(`NotFound`) and before the price consistency check. A retry of an already
recorded receipt through `record_payment_idempotent` still returns the stored
receipt after the resource leaves `Listed`: the guard applies to new receipts
only. `buy_lease` and `record_lease` apply the same rule.

### Reporting anchor failures

`anchor_purchase_receipt` returns an `Error` when an anchor cannot be written,
and a Soroban error rolls the whole invocation back — emitted events included.
A settlement service anchoring many receipts in one transaction therefore loses
both the anchors that would have succeeded and any on-chain record of what went
wrong.

`attempt_anchor_purchase_receipt` is the reporting variant. It performs exactly
the same checks, but turns the three _data_ failures into an `anchrfail` event
and a `false` return instead of reverting:

| Rejected because                           | `AnchorFailureReason` | `anchor_purchase_receipt` returns |
| ------------------------------------------ | --------------------- | --------------------------------- |
| No resource registered under `resource_id` | `ResourceNotFound`    | `NotFound`                        |
| `receipt_hash` empty or over 128 bytes     | `InvalidReceiptHash`  | `InvalidTxHash`                   |
| `(resource_id, buyer)` already anchored    | `DuplicateReceipt`    | `DuplicateReceipt`                |

Authorization is never downgraded to an event: a caller without the verifier
role, or one supplying a malformed `resource_id`, still reverts, so an address
that cannot anchor cannot write to the event log either. A rejected attempt
leaves any existing anchor for the pair untouched.

Rejected attempts are counted per `(resource_id, buyer)` in
`DataKey::AnchorAttempts`, readable through `get_anchor_attempts`, so a
settlement job that keeps retrying a permanently failing pair is throttled
instead of re-running the data checks on every ledger:

| Situation                                                              | `AnchorFailureReason` | Effect                                                                              |
| ---------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------- |
| Retry fewer than `ANCHOR_RETRY_BACKOFF_LEDGERS` (12) ledgers after the last rejection | `RetryTooSoon`        | `anchrfail`, `false`; nothing written, data checks not run                          |
| `MAX_ANCHOR_ATTEMPTS` (5) rejections accumulated                       | `AttemptsExhausted`   | `anchrfail`, `false`; nothing written, data checks not run                          |
| A data rejection that brings the count to `MAX_ANCHOR_ATTEMPTS`        | (the data reason)     | `anchrfail` plus one `anchrxhst` whose topics name the pair and whose data is the final `AnchorAttempts` |
| An anchor is written for the pair (either entry point)                 | —                     | The pair's attempt history is deleted                                               |

Both throttling reasons exist only on this reporting path;
`AnchorFailureReason::as_error` maps them to `InvalidPaymentTransition` so the
mapping stays total.

```rust
pub struct AnchorAttempts {
    pub attempts: u32,            // rejected attempts so far, never above MAX_ANCHOR_ATTEMPTS
    pub last_attempt_ledger: u32, // ledger of the most recent rejection
}
```

```rust
pub struct AnchorFailure {
    pub resource_id: String,
    pub buyer: Address,
    pub receipt_hash: String,      // the hash that was rejected, not the stored one
    pub reason: AnchorFailureReason,
    pub ledger: u32,               // ledger sequence the attempt was rejected at
}
```

Settler recovery entry points emit the exact same `(symbol_short!("anchrfail"), resource_id)` event and additionally persist the latest `AnchorFailure` under `DataKey::AnchorFailure(resource_id, buyer)` (readable by anyone via `get_anchor_failure`, and cleared automatically once an anchor is written):

| Settler entry point | Rejected because | `AnchorFailureReason` |
| --- | --- | --- |
| `record_anchor_failure` | Verifier role unavailable or revoked | `VerifierUnavailable` |
| `retry_anchor_purchase_receipt` | No recorded payment exists for `(resource_id, buyer)` | `NoPaymentRecorded` |
| `retry_anchor_purchase_receipt` | `receipt_hash` empty or over 128 bytes | `InvalidReceiptHash` |
| `retry_anchor_purchase_receipt` | `receipt_hash` differs from the recorded payment's `tx_hash` | `ReceiptHashMismatch` |
| `retry_anchor_purchase_receipt` | Pair already anchored with a different hash | `DuplicateReceipt` |

### Buyer allowlist (#404)

Every resource starts with `AccessPolicy::Public`: any Stellar address may
purchase or lease it. A creator can switch a resource to `Allowlist` with
`set_access_policy`, which restricts `record_payment`,
`record_payment_idempotent`, `buy_lease`, `renew_lease`, and `record_lease` to
buyers added with `grant_buyer_access` (at most `MAX_ALLOWLIST_BATCH` addresses
per call). Other buyers get `BuyerNotAllowlisted`.

`revoke_buyer_access` blocks future purchases and renewals only. Payment
receipts, purchase receipts, and leases recorded before the revocation keep
their terms, and `lease_is_active` still reports an unexpired lease until its
expiry. `has_buyer_access` answers the purchase check for a given buyer.

### Subscriptions (#407)

A creator defines a recurring plan with `set_subscription_plan(id, period_secs,
price_per_period, grace_secs)`. A settler then records each paid term with
`subscribe`, which starts the term at `max(now, current expiry)` so paying early
does not waste the unused part of the current term. `extend_subscription` does
the same arithmetic but requires an existing subscription.

`subscription_status(holder, resource_id)` reads the term against the ledger
timestamp, in seconds:

- `Active` while `now < expiry_timestamp`.
- `GracePeriod` while `expiry_timestamp <= now < expiry_timestamp + grace_secs`.
- `Expired` from `expiry_timestamp + grace_secs` onward.

Each term copies its grace window when it is recorded, so a later plan change
cannot shorten a paid subscription. `disable_subscription_plan` stops new
subscriptions and extensions but leaves recorded terms alone. Holders keep
access through their paid expiry and grace window. Subscriptions reuse the
buyer allowlist from #404.

### Time-limited access leases

A lease is the on-chain half of the access-lease design: an entitlement
"`holder` may access `resource_id` until `expiry_ledger`", keyed by
`DataKey::Lease(resource_id, holder)`, with one lease per pair at a time.
Settlement stays off-chain (USDC moves buyer to creator exactly as it does for
per-request purchases); the registry records the window and lets anyone check
it with a single read.

```rust
pub enum LeaseTier { Hour, Day, Week }
pub enum LeaseState { Pending, Active, Revoked }

pub struct Lease {
    pub resource_id: String,
    pub holder: Address,
    pub tier: LeaseTier,
    pub start_ledger: u32,  // ledger the window opened (the recording ledger)
    pub expiry_ledger: u32, // first ledger at which access is gone
    pub amount: i128,       // USDC stroops paid; equals lease_price at recording time
    pub tx_hash: String,    // settlement transaction hash, 1-128 bytes
    pub state: LeaseState,
    pub recorded_at: u32,
}
```

| Tier   | Duration (`LEASE_*_LEDGERS`)    | Price (`lease_price`)  |
| ------ | ------------------------------- | ---------------------- |
| `Hour` | 720 ledgers                     | 1 × per-request price  |
| `Day`  | 17 280 ledgers                  | 5 × per-request price  |
| `Week` | 120 960 ledgers                 | 20 × per-request price |

Two entry points write a lease. `buy_lease` is the holder's own path: it
records the lease as `Pending` with the hash of the USDC transfer the holder
made, and a settler promotes it with `settle_lease` once that transfer is
confirmed. `record_lease` is the settler's path for payments it has already
confirmed (an x402 settlement, for example) and writes the lease `Active`
directly. Both require a `Listed` resource, `amount == lease_price`, and no
pending or unexpired active lease for the pair; an expired or revoked lease
is replaced.

```text
Pending --settle_lease--> Active --(ledger >= expiry_ledger)--> expired
   |                        |
   +------revoke_lease------+--> Revoked (terminal)
```

`lease_is_active` is the read a paywall needs: `true` only while the lease is
`Active` and the current ledger is below `expiry_ledger`. A holder may renew an active
or unexpired lease before expiry via `renew_lease(holder, resource_id, tier, amount, tx_hash)`.
This extends `expiry_ledger` from the existing `expiry_ledger` by the tier duration with
zero access gap, validates exact pricing and holder authorization, and emits `leasernw`.

#### Fee Configuration Invariance

Existing active leases retain their original price terms (`Lease::amount`), tier duration, and access rights (`lease_is_active`) through any registry-level fee configuration changes (`set_fee_config`, `set_fee_recipient`, or `set_fee_destination`). Fee configuration adjustments only govern future settlement splits and never retroactively alter, invalidate, or terminate pre-existing active leases. New leases and renewals calculate their price terms at execution time using `lease_price(resource_id, tier)`.
The creator revokes with `revoke_lease`, which takes effect immediately. Revocation is
terminal: a revoked lease remains inactive (`lease_is_active == false`) across all resource-state
transitions (freeze, reactivation, dispute, resolve, and tombstone). `get_lease` returns
the record in any state for audit.

### Retry-safe payment recording

`record_payment` keys each receipt by its caller-assigned `receipt_id` and
rejects a second call with the same id as `ReceiptAlreadyExists`. That keeps
receipts unique, but it means a settlement service that retries after a timeout
or a restart cannot tell a duplicate from a payment it already recorded without
first calling `get_payment`.

`record_payment_idempotent` takes the same arguments and runs the same checks
in the same order (settler role and auth, `receipt_id` shape, payer auth,
pause, resource id, amount, `tx_hash` shape), then looks the id up:

| Stored receipt for `receipt_id`                                  | Result                                                                  |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| None                                                             | Recorded exactly as `record_payment` would; emits `payment`; returns it |
| Same `resource_id`, `payer`, `amount`, and `tx_hash`             | Returns the stored receipt as it is now; no write, no event             |
| Any of `resource_id`, `payer`, `amount`, or `tx_hash` different  | `ReceiptAlreadyExists`                                                  |

A retry is answered from the stored receipt, so it keeps working after the
receipt has been settled (it comes back `Settled`), after a partial or full
refund has been recorded (without altering refund state), after the resource's
price has changed, after the resource has been delisted or tombstoned, or when
submitted by a different authorized settler during facilitator failover. It is
still a write entry point, so it returns `ContractPaused` while either the full
registry (`set_paused`) or payment scope (`set_payments_paused`) is paused,
retry or not. A new `receipt_id` whose `tx_hash` already backs another receipt
errors `DuplicateTxHash`, as with `record_payment`.

`record_payment` itself is unchanged: callers that want a duplicate id to be an
error keep calling it.

**Buyer normalization and duplicate protection**: Soroban `Address` values
normalize buyer/payer identities to canonical Stellar StrKey addresses
(`G...`/`C...`), so round-tripping a buyer through its StrKey string resolves to
the exact same identity for both payment receipts and purchase receipt anchors.
Retrying an existing `receipt_id` with a different buyer (on either
`record_payment` or `record_payment_idempotent`) fails with
`ReceiptAlreadyExists`, writes no second payment or secondary buyer index entry
(`PaymentIndex`, `BuyerPayments`, `BuyerResourcePayments`), does not consume the
rejected call's `tx_hash`, and leaves the original buyer's receipt intact.
Reusing an already-recorded `tx_hash` under a new `receipt_id` and different
buyer fails with `DuplicateTxHash`.

### Bounded payment receipt pagination

```rust
pub struct PaymentReceiptPage {
    pub items: Vec<PaymentReceipt>,
    pub next_cursor: Option<u32>,
}
```

Callers can inspect payment receipts without knowing specific receipt IDs beforehand.
`payment_receipt_page(buyer, resource_id, cursor, limit)` provides bounded querying filtered by `buyer` and/or `resource_id`:
- Filtering by `buyer: Some(Address)` reads from `DataKey::BuyerPayments(buyer)` (`Vec<String>` of receipt IDs).
- Filtering by `buyer: Some(Address)` and `resource_id: Some(String)` reads from `DataKey::BuyerResourcePayments(buyer, resource_id)`.
- Filtering by `resource_id: Some(String)` without a buyer reads all receipts for the resource.
- `list_payment_receipts_page(cursor, limit)` provides unfiltered cursor pagination over all stored receipts.
- Pagination is deterministic using numeric `cursor` (index in the secondary vector) and bounded by `limit` (capped at `LIST_PAGE_CAP` = 20).
- Storage and index costs: Indexed upon payment recording (`BuyerPayments` key size ~72 bytes, `BuyerResourcePayments` key size ~104 bytes), keeping overhead bounded and linear with purchase history.

### Moderation state in one read

`flag_details(id)` returns everything a moderation consumer needs in one call,
instead of `get` for the flag, `get_flag_reason_hash` (which errors when no hash
is set), and the `flag` / `unflag` / `flagrsn` event history for who acted.
`is_flagged(id)` answers only whether a flag is active.

```rust
pub struct FlagDetails {
    pub dispute_flag: DisputeFlag,        // NoFlag, or Flagged(reason)
    pub reason_hash: Option<String>,      // set by set_flag_reason_hash; unflagging does not clear it
    pub last_moderator: Option<Address>,  // moderator of the last flag_resource / unflag_resource / set_flag_reason_hash
}
```

`last_moderator` is stored under `DataKey::FlagModerator(id)` and written by
each of those three moderator calls, which also refresh the TTL of any attached
`DataKey::FlagReasonHash(id)` entry so both keys stay synchronized. Rejected
calls and creator writes leave `last_moderator` unchanged, and removing a
moderator preserves their historical address as an audit record. Resources
flagged before this key existed report `None` until a moderator next acts on
them. Both reads error `InvalidResourceId` or `NotFound` like `get`, and stay
available while the registry is paused or after a resource is tombstoned.

### Multi-scheme metadata pointers

To survive a single storage outage or gateway censorship, creators can attach a
bounded set of redundant metadata pointers across schemes (such as `ipfs://`,
`ar://`, `https://`, `http://`, `sha256:`, `sha-256:`, or `0x`) with a
preferred-primary designation:

```rust
pub struct MetadataPointers {
    pub pointers: Vec<String>, // 1..=MAX_METADATA_POINTERS (4) unique valid pointers
    pub primary: u32,          // 0-based index of the preferred pointer
}
```

- `set_metadata_pointers(id, pointers, primary)` validates every pointer with
  the same rules as `update_metadata`, rejects empty, oversized (> 4), or
  duplicate lists and out-of-range `primary` indices with
  `InvalidMetadataPointers`, and mirrors `pointers[primary]` into
  `Resource.metadata` so single-pointer readers remain fully compatible.
- Emits `setptrs` with the stored `MetadataPointers`, plus `updmeta` whenever
  the preferred primary pointer changed.
- Frozen or content-hashed resources may still add or refresh mirrors as long
  as `pointers[primary]` equals the current `Resource.metadata`; changing the
  primary returns `MetadataFrozen`.
- Calling `update_metadata` with a new pointer clears any stored mirror set so
  stale mirrors are never served; a no-op `update_metadata` leaves mirrors
  intact.
- `get_metadata_pointers(id)` returns the stored `MetadataPointers` or falls
  back to `[Resource.metadata]` with `primary = 0` when no mirrors are set.
  Reads stay available while paused or after tombstoning.
- `DataKey::MetadataPointers(id)` TTL is refreshed on `set_metadata_pointers`,
  `get_metadata_pointers`, `extend_resource_ttl`, and any resource mutation
  saved via `save`.

### Registry info (discovery)

```rust
pub struct RegistryInfo {
    pub name: String,                  // stable registry name ("mindvault-vault-registry")
    pub version: String,               // contract crate version (Cargo.toml, CARGO_PKG_VERSION)
    pub resource_schema_version: u32,  // version of the on-chain Resource schema
    pub network_id: BytesN<32>,        // env.ledger().network_id() of the ledger this is deployed on
}
```

`registry_info()` lets an agent/client discover which registry it's talking to —
and confirm it's the network it expects — without hardcoding assumptions or a
separate config lookup. It always succeeds; there is no error case.

For feature detection, `resource_schema_version()` returns
`RESOURCE_SCHEMA_VERSION` as a bare `u32`, so clients can gate on
`resource_schema_version() >= N` without decoding `contract_version()` or
`registry_info()`.

The MindVault MCP's read-only `mindvault_contract_preflight` checks the
configured contract ID against `registry_info()`, compares `network_id` with
the configured network passphrase, and accepts only the Resource schema version
supported by that MCP release. The MCP runs this check before publishing or
submitting an on-chain registration; it does not modify contract state.

### Deployment network guard

| Constant                   | Value                        | Description                                           |
| -------------------------- | ---------------------------- | ----------------------------------------------------- |
| `MAX_METADATA_POINTER_LEN` | `512`                        | Maximum length of the metadata pointer in bytes.      |
| `MAX_TERMS_HASH_LEN`       | `64`                         | Maximum length of the creator terms hash in bytes.    |
| `MAX_TX_HASH_LEN`          | `128`                        | Maximum length of a payment receipt tx hash in bytes. |
| `MAX_PRICE`                | `1_000_000_000_000_000_000`  | Maximum price in USDC base units (100 billion USDC).   |
| `LIST_PAGE_CAP`            | `20`                         | Maximum items returned per page by all `list*` calls. |
| `MAX_ANCHOR_ATTEMPTS`      | `5`                          | Rejected `attempt_anchor_purchase_receipt` calls allowed per `(resource_id, buyer)` before the pair fails fast. |
| `ANCHOR_RETRY_BACKOFF_LEDGERS` | `12`                     | Minimum ledgers between two rejected anchor attempts for the same pair. |
| `LEASE_HOUR_LEDGERS` / `LEASE_DAY_LEDGERS` / `LEASE_WEEK_LEDGERS` | `720` / `17280` / `120960` | Lease duration per `LeaseTier`. |
| `LEASE_HOUR_MULTIPLIER` / `LEASE_DAY_MULTIPLIER` / `LEASE_WEEK_MULTIPLIER` | `1` / `5` / `20` | Lease price multiplier over the per-request price, per `LeaseTier`. |
| `RESOURCE_SCHEMA_VERSION`  | `2`                          | Current `Resource` schema version (tags added in v2). |
| `REGISTRY_NAME`            | `"mindvault-vault-registry"` | Stable name returned by `registry_info()`.            |

Before a deployment is used, call
`initialize_network(env.ledger().network_id())` once. The contract records the
value only when it matches the executing ledger's network ID. This prevents a
deployment script from accidentally configuring a testnet contract with a
mainnet identifier (or the reverse).

- `initialize_network(network_id: BytesN<32>)` returns `NetworkIdMismatch` if
  the supplied ID differs from the current ledger, and
  `NetworkAlreadyInitialized` on any later call.
- `network_id()` returns the stored ID, or `NetworkNotInitialized` until the
  one-time initialization succeeds.

`registry_info().network_id` remains available before initialization as a
read-only observation of the current ledger; use `network_id()` when a client
must require an explicit deployment guard.

### Stateful model harness (#405)

`test/state_machine_proptest.rs` runs randomized command sequences (up to 50
steps, 200 cases) against the registry and a shadow `ModelState`. It covers
registration, the lifecycle table (list/delist, freeze, dispute, resolve,
tombstone), and creator transfers. After every step it checks `count`,
`listed_count`, `creator_listed_count`, `creator_resource_count`, each
resource's state and owner, and `list_by_tag` membership.

A failing case shrinks to a minimal sequence. Proptest records its seed under
`contracts/vault-registry/proptest-regressions/`, and every later
`cargo test -p vault-registry` replays that seed before generating new cases.
To reproduce a failure, run the test with the same file in place. Commit any
regression file that a fix produces so the case stays covered. To run more
cases locally, set `PROPTEST_CASES`.

### Constants

| Constant                   | Value                        | Description                                                                                                                                  |
| -------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAX_METADATA_POINTER_LEN` | `512`                        | Maximum length of the metadata pointer, in bytes.                                                                                            |
| `MAX_TERMS_HASH_LEN`       | `64`                         | Maximum length of the creator terms hash, in bytes.                                                                                          |
| `MAX_TX_HASH_LEN`          | `128`                        | Maximum length of a payment receipt tx hash, in bytes.                                                                                       |
| `MAX_PRICE`                | `10^18`                      | Maximum price, in USDC base units (7 decimals).                                                                                               |
| `LIST_PAGE_CAP`            | `20`                         | Maximum items returned per page by all `list*` calls.                                                                                        |
| `MAX_ANCHOR_ATTEMPTS`      | `5`                          | Rejected `attempt_anchor_purchase_receipt` calls allowed per `(resource_id, buyer)` before the pair fails fast.                               |
| `ANCHOR_RETRY_BACKOFF_LEDGERS` | `12`                     | Minimum ledgers between two rejected anchor attempts for the same pair.                                                                      |
| `LEASE_HOUR_LEDGERS` / `LEASE_DAY_LEDGERS` / `LEASE_WEEK_LEDGERS` | `720` / `17280` / `120960` | Lease duration per `LeaseTier`.                                                                                          |
| `LEASE_HOUR_MULTIPLIER` / `LEASE_DAY_MULTIPLIER` / `LEASE_WEEK_MULTIPLIER` | `1` / `5` / `20` | Lease price multiplier over the per-request price, per `LeaseTier`.                                                     |
| `RESOURCE_SCHEMA_VERSION`  | `2`                          | Current `Resource` schema version (tags added in v2).                                                                                        |
| `REGISTRY_NAME`            | `"mindvault-vault-registry"` | Stable name returned by `registry_info()`.                                                                                                   |
| Constant                   | Value                        | Description                                                                                                                                  |
| -------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAX_METADATA_POINTER_LEN` | `512`                        | Maximum length of the metadata pointer in bytes.                                                                                             |
| `MAX_TERMS_HASH_LEN`       | `64`                         | Maximum length of the creator terms hash in bytes.                                                                                           |
| `MAX_PRICE`                | `1_000_000_000_000_000_000`  | Maximum price in USDC base units (100 billion USDC).                                                                                          |
| `RESOURCE_SCHEMA_VERSION`  | `6`                          | Current `Resource` schema version (`metadata_frozen_at` added in v6).                                                                        |
| `REGISTRY_NAME`            | `"mindvault-vault-registry"` | Stable name returned by `registry_info()`.                                                                                                   |
| `MAX_FEE_BPS`              | `5_000`                      | Maximum fee in basis points (50 %). Neither `platform_fee_bps` nor `royalty_bps` may exceed this individually, and their sum may not either. |
| `FEE_BPS_DENOM`            | `10_000`                     | Basis-point denominator. `amount * fee_bps / FEE_BPS_DENOM` converts a fee to a USDC base-unit amount.                                          |
| `MAX_FEE_DESTINATION_BPS`  | `10_000`                     | Maximum share of the platform fee routed to a burn or charity destination.                                                                         |
| `MIN_CREATOR_SHARE_BPS`    | `5_000`                      | Minimum creator payout share (50 %). `validate_price` requires `price > platform_fee_bps + royalty_bps`, guaranteeing the creator always receives a positive remainder of at least 50 % of each sale. |
| `ADMIN_NOMINATION_MIN_GAP` | `17_280` (≈1 day)            | Minimum ledger distance between `nominate_new_admin` and `accept_admin`. Prevents a compromised admin from batching both steps in a single transaction. |
| `REPAIR_INDEX_CHUNK_CAP`   | `50`                         | Maximum ids accepted by one `repair_index_chunk` call, bounding each chunked index-repair transaction on large registries.                               |

`price` is an `i128` in **USDC base units** (7 decimal places, so
`10_000_000` base units = 1 USDC). A USDC base unit is *not* a stroop: a
stroop is 10^-5 XLM, so scaling by 10^5 would be a 100x error. The canonical
conversion factor is `USDC_BASE_UNITS_PER_USDC`.
Examples: `1_000_000` = 0.10 USDC, `10_000_000` = 1.00 USDC, `500_000` = 0.05 USDC.

### WASM size budget

This contract enforces a strictly tracked optimized WASM size budget in CI
(`stellar contract build --optimize`). Currently the limit is **114,688 bytes
(112 KB)**, against a current optimized size of ~107 KB.

The budget has been raised as the surface grew: from a stale 10 KB figure to
28 KB (tags, pagination, admin, terms hashes), to 36 KB (`registry_info`, the
verifier role, the on-chain verification mirror, metadata freeze, index
repair), and to 96 KB for everything that landed after that — the lifecycle
state machine, the moderator role and dispute flags, fee config, the tag index
and its repair, the deployment network guard, payment receipts and the settler
role, purchase receipt anchoring, and the emergency pause. That last raise was
overdue: the crate did not compile for a stretch, so the 36 KB gate could not
be measured against the code it was meant to guard. The raise to 112 KB came
with time-limited access leases, the anchor attempt cap and back-off, and the
cursor-based `*_page` listings: twelve new methods and six new types took the
build from ~91 KB to ~107 KB, almost entirely spec entries and generated XDR
conversions, with the release profile already at `opt-level = "z"`, LTO, one
codegen unit and stripped symbols. If genuine feature
additions push past the current limit, raise the ceiling passed to
`scripts/check-wasm-size.mjs` in `.github/workflows/contract-ci.yml` and
`contract/contracts/vault-registry/Makefile`, update
`docs/contract-wasm-size-budget.md`, and explain the growth in your PR
description.

Run the check and see per-function hotspots locally with:

```bash
node scripts/check-wasm-size.mjs \
  --wasm contract/target/wasm32v1-none/release/vault_registry.wasm \
  --max-bytes 114688
```

The script exits non-zero when the artifact exceeds the ceiling and logs a
section breakdown plus hotspots via `twiggy` or `wasm-objdump` when installed.
See `docs/contract-wasm-size-budget.md` for the release profile audit.

### Storage footprint

The WASM budget above covers code size; it says nothing about what the contract
_stores_, which is what Soroban charges rent for. The
`storage_footprint_report` test measures the XDR size of every ledger entry
class the registry writes and fails when one grows past its budget:

```bash
cd contracts/vault-registry && make footprint
```

See [`docs/contract-storage-footprint.md`](../docs/contract-storage-footprint.md)
for the current table, per-operation aggregates, and the procedure for raising
a budget deliberately.

### Emergency pause

The contract supports an admin-controlled emergency pause via `set_paused(admin, bool)`.
`set_paused(admin, true)` creates an indefinite pause, while
`set_paused_until(admin, pause_until)` schedules a pause until an absolute Unix
ledger timestamp in seconds. A deadline at or before the current ledger timestamp
resumes immediately; once the ledger reaches a future deadline, the registry
automatically resumes without a separate transaction.

When paused, every write method (`register`, `set_price`, `update_metadata`,
`freeze_metadata`, `set_verification_status`, `set_tags`, `transfer_ownership`,
`propose_transfer`, `accept_transfer`, `cancel_transfer`, `set_listed`, `delist`,
`repair_index`, `repair_index_chunk`, `set_terms_hash`, `record_payment`, `record_payment_idempotent`)
returns `Error::ContractPaused` (code `40`) without modifying any state.

Read-only methods (`get`, `exists`, `list*`, `count`, `get_owner`, `registry_info`,
`contract_version`, `get_terms_hash`, `get_payment_receipt`, `is_flagged`,
`flag_details`, `is_paused`, `is_verifier`, `admin`, `pending_admin`) remain
available while paused.

`is_paused()` returns the current effective pause state, and `pause_until()` returns
the active scheduled deadline when one exists. `set_paused` emits a `pause` event
with data `(paused: bool, admin: Address)` on every call, including no-op
transitions. `set_paused_until` additionally emits a `pause_until` event with
data `(pause_until: u64, admin: Address)`.

Only the current admin can call `set_paused`. Errors `AdminNotSet` if no admin
has been set, or `Unauthorized` if the caller does not match the stored admin.

#### Payment-scope pause

`set_payments_paused(admin, true)` arms a second, independent pause that blocks
payment, refund, anchor, and lease state writes while catalog management and all
read-only methods stay available. The registry does not custody or transfer
USDC; this pause rejects registry state transitions and cannot stop off-contract
payment transfers.

The write-path pause matrix is:

| Method | Global pause | Payment-scope pause |
| --- | --- | --- |
| `record_payment` | Blocked | Blocked |
| `record_payment_idempotent` | Blocked | Blocked |
| `settle_payment` | Blocked | Blocked |
| `record_creator_refund` | Blocked | Blocked |
| `record_admin_refund` | Blocked | Blocked |
| `anchor_purchase_receipt` | Blocked | Blocked |
| `attempt_anchor_purchase_receipt` | Blocked | Blocked |
| `override_purchase_receipt_anchor` | Blocked | Blocked |
| `record_anchor_failure` | Blocked | Blocked |
| `retry_anchor_purchase_receipt` | Blocked | Blocked |
| `buy_lease` | Blocked | Blocked |
| `record_lease` | Blocked | Blocked |
| `settle_lease` | Blocked | Blocked |
| `renew_lease` | Blocked | Blocked |
| `subscribe` | Blocked | Blocked |
| `extend_subscription` | Blocked | Blocked |
| `revoke_lease` | Blocked | Blocked |

Each rejected call returns `Error::ContractPaused` without changing contract
state. This matrix is exercised by
[`payment_pause_matrix.rs`](./contracts/vault-registry/src/test/payment_pause_matrix.rs).

The global pause remains broader (blocks all writes). `is_payments_paused()` is
independent of `is_paused()`. `set_payments_paused` requires the current admin,
emits `paypause` on every call (including no-ops), and is indefinite.

### Generating bindings

The TypeScript client bindings must stay in sync with the contract interface. If you
change the contract signature, regenerate them:

```bash
CONTRACT_WASM=contract/target/wasm32v1-none/release/vault_registry.wasm pnpm contract:bindings
```

> [!IMPORTANT]
> CI strictly enforces binding freshness. If you forget to run this script and commit
> the updated `packages/registry-client/src/generated/index.ts`, the `Contract CI`
> workflow will fail.

### Develop

From the repository root, run the contract tests with:

```bash
cd contract && cargo test
```

The package-level build-and-test command is:

```bash
cd contract/contracts/vault-registry && make test
```

To build the WASM directly:

```bash
cd contract && stellar contract build --manifest-path Cargo.toml
```

### Deploy (testnet)

> [!IMPORTANT]
> Before deploying a new WASM to any network, complete the full
> **[Contract Upgrade Checklist](../docs/contract-upgrade-checklist.md)** — it
> covers build verification, WASM size budget, network identity checks, binding
> regeneration, admin role bootstrap, and post-deploy smoke tests.
> Run `make preflight` from `contract/contracts/vault-registry/` to execute
> all locally-verifiable steps in one command.

```bash
# One-time: create & fund an identity
stellar keys generate deployer --network testnet --fund

stellar contract deploy \
  --wasm target/wasm32v1-none/release/vault_registry.wasm \
  --source deployer \
  --network testnet
```

The command prints the deployed contract ID — wire it into the server config so
the backend can record resources on registration.

### Testnet Deployment

The current canonical testnet deployment:

| Field            | Value                                                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Contract ID      | `CDQKUIADLO5S5WEHEUTTXX2M45WAHVRU2PBEBD6ZGDKMOP5A72FJ3OD4`                                                                  |
| Wasm Hash        | `fa60c0c2086fddf6add8abc7e1b191e1368ed62983f4e967069fc4b4d679c8eb`                                                          |
| Deployer Address | `GDAL5CGX7PU56PS2GJW65JNZSN7VLWI6R7H7E3G2HVS5R6XQQI2NJX34`                                                                  |
| Network          | Stellar Testnet (`Test SDF Network ; September 2015`)                                                                       |
| Soroban RPC      | `https://soroban-testnet.stellar.org`                                                                                       |
| Deployment Date  | 2026-05-27                                                                                                                  |
| Explorer         | [stellar.expert](https://stellar.expert/explorer/testnet/contract/CDQKUIADLO5S5WEHEUTTXX2M45WAHVRU2PBEBD6ZGDKMOP5A72FJ3OD4) |

Set `VAULT_REGISTRY_CONTRACT_ID` and `SOROBAN_RPC_URL` in the server `.env`
(see [`server/.env.example`](../server/.env.example)) so the backend can
record/read resources on this contract.

> [!NOTE]
> This deployment predates `registry_info()`, `creator_resource_count()`,
> `list_by_creator()`, and the two-step admin model. Redeploy and update this
> table's Contract ID / Wasm Hash after shipping those changes to testnet.

### Emergency pause

See [contract-registry-pause-decision.md](../docs/contract-registry-pause-decision.md)
for the original architecture spike. The pause feature is now implemented — see the
**Emergency pause** section above for the full API.

> **Note:** the deployment above predates `tags`, the two-step admin/transfer
> flows, `creator_resource_count`, terms hashes, the verifier role, the
> on-chain verification mirror, metadata freezing, and index repair
> described in this README. Redeploy from current source and update this
> table (plus `VAULT_REGISTRY_CONTRACT_ID` and the generated TS bindings via
> `pnpm contract:bindings`) to pick them up.

### Ideas for contributors

- Optional escrow/refund extension (see the root README's "Not Yet Built").
- Tag-based discovery (`list_by_tag`) — see
  [`docs/tag-index-repair-design.md`](../docs/tag-index-repair-design.md) for
  the repair contract an on-chain tag index must satisfy before it ships.

### Batch Reads and Resale Royalties (#232, #233, #236, #239)
- `get_owner_many(ids)`: Batch ownership lookup returning a positional `Vec<Option<Address>>`.
- `get_many_ordered(ids)`: Typed list-ordered batch resource lookup returning `Vec<ResourceBatchItem>`.
- `set_resale_royalty(id, royalty_bps, recipient)`: Opt-in creator resale royalty (fee on transfer) capped at 2500 bps (25%).
- `resource_schema_version()`: Directly query the integer schema version (`RESOURCE_SCHEMA_VERSION = 2`) without decoding version strings.
