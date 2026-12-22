/**
 * Advertised MCP `outputSchema` values for tools with structured results (#553).
 *
 * Each schema is the contract a client can validate `structuredContent` against.
 * Absent values are explicit `null`s where the handler already uses that
 * convention (receipt export, catalog items, wallet address).
 *
 * Tools that sometimes return prose (publish verification failure, missing tx
 * hash) share `TEXT_RESULT_SCHEMA` as a `oneOf` variant so every success still
 * carries a payload.
 */

/** Non-JSON success (insufficient funds, verification rejected, missing hash). */
export const TEXT_RESULT_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", const: "text" },
    message: { type: "string" },
  },
  required: ["status", "message"],
} as const;

const CATALOG_ITEM_SCHEMA = {
  type: "object",
  properties: {
    id: { type: ["string", "null"] },
    title: { type: ["string", "null"] },
    price: { type: ["string", "number", "null"] },
    description: { type: ["string", "null"] },
    accessUrl: { type: ["string", "null"] },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["id", "title", "price", "description", "accessUrl", "tags"],
} as const;

export const CATALOG_LIST_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    items: { type: "array", items: CATALOG_ITEM_SCHEMA },
    notice: { type: ["string", "null"] },
    truncated: { type: "boolean" },
  },
  required: ["items", "notice", "truncated"],
} as const;

export const WALLET_SETUP_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    profile: { type: "string" },
    address: { type: "string" },
    persisted: { type: "boolean" },
  },
  required: ["profile", "address", "persisted"],
} as const;

export const WALLET_IMPORT_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    profile: { type: "string" },
    address: { type: "string" },
    network: { type: "string" },
    persisted: { type: "boolean" },
  },
  required: ["profile", "address", "network", "persisted"],
} as const;

export const WALLET_INFO_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    profile: { type: "string" },
    address: { type: "string" },
    xlmBalance: { type: "string" },
    xlmReserve: { type: "string" },
    xlmAvailable: { type: "string" },
    usdcBalance: { type: "string" },
    usdcStatus: { type: "string" },
    publisherRegistered: { type: "boolean" },
    note: { type: ["string", "null"] },
  },
  required: [
    "profile",
    "address",
    "xlmBalance",
    "xlmReserve",
    "xlmAvailable",
    "usdcBalance",
    "usdcStatus",
    "publisherRegistered",
    "note",
  ],
} as const;

export const USE_PROFILE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    profile: { type: "string" },
    address: { type: ["string", "null"] },
    publisherRegistered: { type: ["boolean", "null"] },
  },
  required: ["profile", "address", "publisherRegistered"],
} as const;

const BALANCE_ROW_SCHEMA = {
  type: "object",
  properties: {
    profile: { type: ["string", "null"] },
    address: { type: "string" },
    network: { type: "string" },
    active: { type: ["boolean", "null"] },
    publisherRegistered: { type: ["boolean", "null"] },
    xlmBalance: { type: ["string", "null"] },
    xlmReserve: { type: ["string", "null"] },
    xlmAvailable: { type: ["string", "null"] },
    usdcBalance: { type: ["string", "null"] },
    usdcStatus: { type: ["string", "null"] },
    note: { type: ["string", "null"] },
  },
  required: [
    "profile",
    "address",
    "network",
    "active",
    "publisherRegistered",
    "xlmBalance",
    "xlmReserve",
    "xlmAvailable",
    "usdcBalance",
    "usdcStatus",
    "note",
  ],
} as const;

export const WALLET_BALANCES_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    requestedAt: { type: "string" },
    platform: {
      type: ["object", "null"],
      properties: {
        configured: { type: "boolean" },
        ...BALANCE_ROW_SCHEMA.properties,
      },
      required: ["configured", ...BALANCE_ROW_SCHEMA.required],
    },
    agents: { type: "array", items: BALANCE_ROW_SCHEMA },
    count: { type: "integer" },
    statistics: {
      type: "object",
      properties: {
        network: { type: "string" },
        totalUsdc: { type: "string" },
        totalXlm: { type: "string" },
      },
      required: ["network", "totalUsdc", "totalXlm"],
    },
    spendSummary: {
      type: "object",
      properties: {
        profile: { type: "string" },
        network: { type: "string" },
        asset: { type: "string", const: "USDC" },
        currentBalanceUsdc: { type: ["string", "null"] },
        estimatedPendingSpendUsdc: { type: ["string", "null"] },
        pendingPurchaseCount: { type: "integer" },
        pricedPendingPurchaseCount: { type: "integer" },
        configuredAutoPayCeilingUsdc: { type: "string" },
        estimateBasis: { type: "string" },
      },
      required: [
        "profile",
        "network",
        "asset",
        "currentBalanceUsdc",
        "estimatedPendingSpendUsdc",
        "pendingPurchaseCount",
        "pricedPendingPurchaseCount",
        "configuredAutoPayCeilingUsdc",
        "estimateBasis",
      ],
    },
    message: { type: "string" },
  },
  required: [
    "source",
    "requestedAt",
    "platform",
    "agents",
    "count",
    "statistics",
    "spendSummary",
    "message",
  ],
} as const;

export const SERVER_ENDPOINTS_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    baseUrl: { type: "string" },
    openapi: { type: ["string", "null"] },
    server: { type: ["object", "null"] },
    endpointCount: { type: "integer" },
    operations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          method: { type: "string" },
          path: { type: "string" },
          operationId: { type: ["string", "null"] },
          tags: { type: "array", items: { type: "string" } },
          summary: { type: ["string", "null"] },
        },
        required: ["method", "path", "operationId", "tags", "summary"],
      },
    },
    paths: { type: "array", items: { type: "string" } },
    message: { type: "string" },
  },
  required: [
    "source",
    "baseUrl",
    "openapi",
    "server",
    "endpointCount",
    "operations",
    "paths",
    "message",
  ],
} as const;

export const LIST_PROFILES_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    active: { type: "string" },
    profiles: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          address: { type: ["string", "null"] },
          publisherRegistered: { type: "boolean" },
          active: { type: "boolean" },
        },
        required: ["name", "address", "publisherRegistered", "active"],
      },
    },
  },
  required: ["active", "profiles"],
} as const;

export const PREVIEW_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    id: {},
    title: {},
    description: {},
    price: {},
    type: {},
    verificationStatus: {},
    accessUrl: {},
    offlineCache: { type: "string" },
  },
  required: ["id", "title", "description", "price", "type", "verificationStatus", "accessUrl"],
} as const;

const DRY_RUN_SCHEMA = {
  type: "object",
  properties: {
    mode: { type: "string", const: "dry-run" },
    operation: { type: "string" },
    validation: { type: "object" },
    intentions: { type: "object" },
    steps: { type: "array", items: { type: "string" } },
  },
  required: ["mode", "operation", "validation", "intentions", "steps"],
} as const;

const MUTATION_SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    before: {},
    after: {},
    changedFields: { type: "array", items: { type: "string" } },
    txHash: { type: ["string", "null"] },
    failureGuidance: { type: ["array", "null"] },
  },
  required: ["before", "after", "changedFields", "txHash"],
} as const;

/**
 * The settlement-confirmation block `mindvault_buy` adds to its summary when
 * wait is set (#888): whether the payment transaction was polled, its last
 * status, and whether it reached a terminal status before the deadline.
 */
export const SETTLEMENT_SCHEMA = {
  type: "object",
  properties: {
    polled: { type: "boolean" },
    txHash: { type: ["string", "null"] },
    status: { type: ["string", "null"] },
    settled: { type: "boolean" },
    success: { type: "boolean" },
    timedOut: { type: "boolean" },
    attempts: { type: "integer" },
    skipped: { type: "boolean" },
    retryable: { type: "boolean" },
    message: { type: "string" },
  },
  required: [
    "polled",
    "txHash",
    "status",
    "settled",
    "success",
    "timedOut",
    "attempts",
    "skipped",
    "retryable",
    "message",
  ],
} as const;

const BUY_SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    ...MUTATION_SUMMARY_SCHEMA.properties,
    after: {
      type: "object",
      properties: {
        receipt: {
          type: ["object", "null"],
          properties: {
            paymentId: { type: ["string", "null"] },
            amount: { type: ["string", "number", "null"] },
            currency: { type: ["string", "null"] },
            paidTo: { type: ["string", "null"] },
            paidAt: { type: ["string", "null"] },
          },
        },
      },
    },
    settlement: SETTLEMENT_SCHEMA,
  },
  required: [...MUTATION_SUMMARY_SCHEMA.required, "settlement"],
  description:
    "mindvault_buy result: the purchase diff plus a settlement-confirmation block describing how far the payment transaction got before returning.",
} as const;

export const PUBLISH_BUY_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [MUTATION_SUMMARY_SCHEMA, DRY_RUN_SCHEMA, TEXT_RESULT_SCHEMA],
} as const;

export const BUY_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [BUY_SUMMARY_SCHEMA, DRY_RUN_SCHEMA, TEXT_RESULT_SCHEMA],
} as const;

export const REGISTER_ONCHAIN_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [MUTATION_SUMMARY_SCHEMA, DRY_RUN_SCHEMA, TEXT_RESULT_SCHEMA],
} as const;

const LEASE_VIEW_SCHEMA = {
  type: "object",
  properties: {
    resourceId: { type: "string" },
    holder: { type: "string" },
    tier: { type: "string", enum: ["hour", "day", "week"] },
    state: { type: "string" },
    startLedger: { type: "integer" },
    expiryLedger: { type: "integer" },
    amountStroops: { type: "string" },
    amountUsdc: { type: "string" },
    txHash: { type: "string" },
    recordedAt: { type: "integer" },
  },
  required: ["resourceId", "holder", "tier", "state", "startLedger", "expiryLedger", "amountUsdc"],
} as const;

const LEASE_BUY_SUCCESS_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", const: "success" },
    resourceId: { type: "string" },
    tier: { type: "string" },
    creator: { type: "string" },
    priceStroops: { type: "string" },
    priceUsdc: { type: "string" },
    paymentTxHash: { type: "string" },
    paymentExplorerUrl: { type: ["string", "null"] },
    lease: LEASE_VIEW_SCHEMA,
    next: { type: "string" },
  },
  required: ["status", "resourceId", "tier", "priceUsdc", "paymentTxHash", "lease"],
} as const;

export const LEASE_BUY_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [LEASE_BUY_SUCCESS_SCHEMA, DRY_RUN_SCHEMA, TEXT_RESULT_SCHEMA],
} as const;

export const LEASE_STATUS_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    resourceId: { type: "string" },
    holder: { type: "string" },
    found: { type: "boolean" },
    active: { type: "boolean" },
    lease: LEASE_VIEW_SCHEMA,
    message: { type: "string" },
    contract: { type: "string" },
    network: { type: "string" },
  },
  required: ["source", "resourceId", "holder", "found", "active", "message"],
} as const;

export const PUBLISH_STATUS_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    resourceId: { type: "string" },
    title: { type: ["string", "null"] },
    verificationStatus: { type: "string" },
    listed: { type: ["boolean", "null"] },
    onchainStatus: { type: ["string", "null"] },
    onchainTxHash: { type: ["string", "null"] },
    contentHash: { type: ["string", "null"] },
    accessUrl: { type: ["string", "null"] },
    verification: { type: ["object", "null"] },
    polled: { type: "boolean" },
    attempts: { type: "integer" },
    settled: { type: "boolean" },
    timedOut: { type: "boolean" },
    message: { type: "string" },
  },
  required: [
    "resourceId",
    "title",
    "verificationStatus",
    "listed",
    "onchainStatus",
    "onchainTxHash",
    "contentHash",
    "accessUrl",
    "verification",
    "polled",
    "attempts",
    "settled",
    "timedOut",
    "message",
  ],
} as const;

export const PURCHASE_HISTORY_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    count: { type: "integer" },
    purchases: {
      type: "array",
      items: {
        type: "object",
        properties: {
          resourceId: { type: "string" },
          amount: { type: "string" },
          network: { type: "string" },
          txHash: { type: ["string", "null"] },
          timestamp: { type: "string" },
          receiptRef: { type: ["string", "null"] },
          title: { type: "string" },
          profile: { type: "string" },
          // Pre-resolved Stellar Expert URL for the settlement transaction.
          // Null when txHash was not recorded. Pass txHash to mindvault_tx_status
          // to check live on-chain settlement status.
          explorerUrl: { type: ["string", "null"] },
        },
        required: [
          "resourceId",
          "amount",
          "network",
          "txHash",
          "timestamp",
          "receiptRef",
          "explorerUrl",
        ],
      },
    },
    message: { type: "string" },
  },
  required: ["count", "purchases"],
} as const;

export const REGISTRY_LOOKUP_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    found: { type: "boolean" },
    id: {},
    resourceId: { type: "string" },
    creator: {},
    price: {},
    metadata: {},
    listed: {},
    tags: {},
    message: { type: "string" },
    next: { type: "string" },
    contract: {},
    network: {},
    rpc: {},
  },
  required: ["source", "found", "contract"],
} as const;

export const REGISTRY_LIST_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    start: { type: "integer" },
    limit: { type: "integer" },
    count: { type: "integer" },
    resources: { type: "array" },
    message: { type: "string" },
    contract: {},
    network: {},
    rpc: {},
  },
  required: ["source", "start", "limit", "count", "resources", "contract"],
} as const;

export const REGISTRY_COUNT_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    count: { type: "integer" },
    listedCount: { type: "integer" },
    creatorCount: { type: "integer" },
    creator: { type: "string" },
    contract: {},
    network: {},
    rpc: {},
  },
  required: ["source", "count", "listedCount", "contract"],
} as const;

export const REGISTRY_INFO_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    contractId: { type: "string" },
    networkPassphrase: { type: "string" },
    rpcUrl: { type: "string" },
    network: { type: "string" },
    x402Network: { type: "string" },
    resourceFields: { type: "array", items: { type: "string" } },
    mainnetDiagnostics: { type: "string" },
  },
  required: [
    "contractId",
    "networkPassphrase",
    "rpcUrl",
    "network",
    "x402Network",
    "resourceFields",
    "mainnetDiagnostics",
  ],
} as const;

export const CONTRACT_PREFLIGHT_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ready", "blocked", "error", "skipped"] },
    ready: { type: "boolean" },
    message: { type: "string" },
    contractId: { type: "string" },
    network: { type: "string" },
    rpcUrl: { type: "string" },
    expectedNetworkId: { type: "string" },
    deployedNetworkId: { type: ["string", "null"] },
    registryName: { type: ["string", "null"] },
    deployedSchemaVersion: { type: ["integer", "null"] },
    supportedSchemaVersions: { type: "array", items: { type: "integer" } },
    issues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          field: { type: "string", enum: ["contractId", "registry", "networkId", "schemaVersion"] },
          expected: { type: "string" },
          actual: { type: "string" },
          action: { type: "string" },
        },
        required: ["field", "expected", "actual", "action"],
      },
    },
  },
  required: [
    "status",
    "ready",
    "message",
    "contractId",
    "network",
    "rpcUrl",
    "expectedNetworkId",
    "deployedNetworkId",
    "registryName",
    "deployedSchemaVersion",
    "supportedSchemaVersions",
    "issues",
  ],
} as const;

export const NETWORK_PROFILE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    stellarNetwork: { type: "string" },
    x402Network: { type: "string" },
    sorobanRpcUrl: { type: "string" },
    horizonUrl: { type: "string" },
    registryContractId: { type: "string" },
    usdcContractId: {},
    timeouts: {},
    retries: {},
    warnings: { type: "array", items: { type: "string" } },
  },
  required: [
    "stellarNetwork",
    "x402Network",
    "sorobanRpcUrl",
    "horizonUrl",
    "registryContractId",
    "usdcContractId",
    "warnings",
  ],
} as const;

export const CONSISTENCY_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    resourceId: { type: "string" },
    apiFound: { type: "boolean" },
    onchainFound: { type: "boolean" },
    onchainError: { type: ["string", "null"] },
    matches: { type: "object" },
    mismatches: { type: "object" },
    missingInApi: { type: "array" },
    missingInOnchain: { type: "array" },
    summary: { type: "string" },
  },
  required: [
    "resourceId",
    "apiFound",
    "onchainFound",
    "onchainError",
    "matches",
    "mismatches",
    "missingInApi",
    "missingInOnchain",
    "summary",
  ],
} as const;

export const ATTESTATION_VERIFICATION_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    resourceId: { type: "string" },
    expectedAttestationHash: { type: "string" },
    registeredAttestationHash: { type: ["string", "null"] },
    matches: { type: "boolean" },
    verified: { type: "boolean" },
    summary: { type: "string" },
    contract: { type: "string" },
    network: { type: ["string", "null"] },
    rpc: { type: ["string", "null"] },
  },
  required: [
    "source",
    "resourceId",
    "expectedAttestationHash",
    "registeredAttestationHash",
    "matches",
    "verified",
    "summary",
    "contract",
  ],
} as const;

export const AGENT_STATUS_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: true,
} as const;

export const METRICS_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [
    {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
        since: { type: ["string", "null"] },
        toolDurationBudgetMs: { type: ["integer", "null"] },
        totals: { type: "object" },
        payments: { type: "object" },
        tools: { type: "object" },
        message: { type: "string" },
      },
      required: ["enabled"],
    },
    {
      type: "object",
      description:
        "The same snapshot rendered as an OTLP/JSON ExportMetricsServiceRequest body when format=otlp.",
      required: ["resourceMetrics"],
    },
  ],
} as const;

const TX_FOUND_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string" },
    hash: { type: "string" },
    ledger: {},
    ledgerCloseTime: { type: ["string", "null"] },
    applicationOrder: {},
    feeBump: {},
    envelopeXdr: {},
    resultXdr: {},
    resultMetaXdr: {},
    message: { type: "string" },
    oldestLedger: {},
    latestLedger: {},
  },
  required: ["status", "hash"],
} as const;

export const TX_STATUS_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [TX_FOUND_SCHEMA, TEXT_RESULT_SCHEMA],
} as const;

const ONCHAIN_MUTATION_SUCCESS = {
  type: "object",
  properties: {
    status: { type: "string" },
    resourceId: { type: "string" },
    txHash: { type: ["string", "null"] },
    metadata: { type: "string" },
    price: { type: "string" },
    newCreator: { type: "string" },
    listed: { type: "boolean" },
  },
  required: ["status", "resourceId", "txHash"],
} as const;

export const ONCHAIN_MUTATION_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [ONCHAIN_MUTATION_SUCCESS, DRY_RUN_SCHEMA, TEXT_RESULT_SCHEMA],
} as const;

export const FEE_CONFIG_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    configured: { type: "boolean" },
    platformFeeBps: { type: "integer" },
    royaltyBps: { type: "integer" },
    totalFeeBps: { type: "integer" },
    creatorPayoutBps: { type: "integer" },
    creatorPayoutPercent: { type: "string" },
    feeRecipient: { type: ["string", "null"] },
    message: { type: "string" },
    contract: {},
    network: {},
    rpc: {},
  },
  required: ["source", "configured", "contract"],
} as const;

export const RECOVER_CACHE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    action: { type: "string" },
    message: { type: "string" },
  },
  required: ["source", "action", "message"],
} as const;

const BATCH_PUBLISH_ITEM_SCHEMA = {
  type: "object",
  properties: {
    index: { type: "number" },
    title: { type: "string" },
    id: { type: ["string", "null"] },
    verificationStatus: { type: "string", enum: ["approved", "rejected", "error"] },
    onchainStatus: { type: ["string", "null"] },
    flags: { type: "array", items: { type: "string" } },
    error: { type: "string" },
  },
  required: ["index", "title", "id", "verificationStatus", "onchainStatus"],
} as const;

export const PUBLISH_BATCH_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    requested: { type: "number" },
    verified: { type: "number" },
    rejected: { type: "number" },
    errored: { type: "number" },
    onchainStatus: { type: "string" },
    txHash: { type: ["string", "null"] },
    items: { type: "array", items: BATCH_PUBLISH_ITEM_SCHEMA },
  },
  required: ["requested", "verified", "rejected", "errored", "onchainStatus", "txHash", "items"],
} as const;

/** Tools that must stay text-only (no schema, no structuredContent). */
export const TEXT_ONLY_TOOLS = [
  "mindvault_repair_sponsored_account",
  "mindvault_terms",
  "mindvault_check_bindings",
  "mindvault_reset",
  "mindvault_backup_state",
  "mindvault_preview_state_migration",
  "mindvault_apply_state_migration",
  "mindvault_export_state_selective",
  "mindvault_import_state_selective",
  "mindvault_restore_state",
  "mindvault_verify_install",
  "mindvault_registry_health",
  "mindvault_check_state_permissions",
  "mindvault_register",
  "mindvault_rotate_publisher_key",
  "mindvault_set_tags",
  "mindvault_prewarm_catalog",
  "mindvault_client_config",
  "mindvault_mainnet_banner",
  "mindvault_switch_network_profile",
  "mindvault_resource_provenance",
  "mindvault_resource_change_log",
] as const;

/** Output schema for mindvault_pending_transfer. */
export const PENDING_TRANSFER_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string" },
    resourceId: { type: "string" },
    found: { type: "boolean" },
    proposedNewOwner: { type: ["string", "null"] },
    message: { type: "string" },
    contract: { type: "string" },
    network: { type: "string" },
    rpc: { type: "string" },
  },
  required: ["source", "resourceId", "found", "message", "contract"],
} as const;

/** Output schema for mindvault_batch_catalog_lookup. */
export const BATCH_CATALOG_LOOKUP_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    requested: { type: "integer" },
    found: { type: "integer" },
    missing: { type: "integer" },
    items: { type: "array" },
    message: { type: "string" },
  },
  required: ["requested", "found", "missing", "items"],
} as const;

/** Output schema for mindvault_preview_metadata_hash. */
export const METADATA_HASH_PREVIEW_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    resourceId: { type: "string" },
    pointer: { type: ["string", "null"] },
    report: { type: "object" },
    message: { type: "string" },
  },
  required: ["resourceId"],
} as const;

/** Output schema for mindvault_publish_template. */
export const PUBLISH_TEMPLATE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    resourceType: { type: "string" },
    template: { type: "object" },
    message: { type: "string" },
  },
  required: ["resourceType", "template"],
} as const;

/** Output schema for mindvault_subscribe_resource. */
export const RESOURCE_SUBSCRIPTION_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    resourceId: { type: "string" },
    snapshot: { type: "object" },
    message: { type: "string" },
  },
  required: ["resourceId"],
} as const;

/** Output schema for mindvault_portfolio_health (#434). */
export const PORTFOLIO_HEALTH_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    schema: { type: "string", const: "mindvault.portfolio-health/v1" },
    checkedAt: { type: "string" },
    network: { type: "string", enum: ["testnet", "mainnet"] },
    horizonUrl: { type: "string" },
    thresholds: {
      type: "object",
      properties: {
        minSpendableXlm: { type: "string" },
        minUsdcBalance: { type: "string" },
        baseReserveXlm: { type: "string" },
      },
      required: ["minSpendableXlm", "minUsdcBalance", "baseReserveXlm"],
    },
    concurrency: { type: "integer" },
    summary: {
      type: "object",
      properties: {
        totalProfiles: { type: "integer" },
        healthy: { type: "integer" },
        warning: { type: "integer" },
        critical: { type: "integer" },
        unfunded: { type: "integer" },
        noWallet: { type: "integer" },
        errors: { type: "integer" },
        totalXlmBalance: { type: "string" },
        totalSpendableXlm: { type: "string" },
        totalUsdcBalance: { type: "string" },
      },
      required: [
        "totalProfiles",
        "healthy",
        "warning",
        "critical",
        "unfunded",
        "noWallet",
        "errors",
        "totalXlmBalance",
        "totalSpendableXlm",
        "totalUsdcBalance",
      ],
    },
    profiles: {
      type: "array",
      items: {
        type: "object",
        properties: {
          profile: { type: "string" },
          active: { type: "boolean" },
          network: { type: "string", enum: ["testnet", "mainnet"] },
          address: { type: ["string", "null"] },
          status: {
            type: "string",
            enum: ["healthy", "warning", "critical", "unfunded", "no_wallet", "error"],
          },
          accountExists: { type: ["boolean", "null"] },
          xlm: {
            type: ["object", "null"],
            properties: {
              balanceXlm: { type: "string" },
              subentryCount: { type: "integer" },
              baseReserveXlm: { type: "string" },
              minimumReserveXlm: { type: "string" },
              spendableXlm: { type: "string" },
              estimatedTxRunway: { type: "integer" },
            },
            required: [
              "balanceXlm",
              "subentryCount",
              "baseReserveXlm",
              "minimumReserveXlm",
              "spendableXlm",
              "estimatedTxRunway",
            ],
          },
          hasUsdcTrustline: { type: ["boolean", "null"] },
          usdcBalance: { type: ["string", "null"] },
          warnings: {
            type: "array",
            items: {
              type: "object",
              properties: {
                code: { type: "string" },
                message: { type: "string" },
              },
              required: ["code", "message"],
            },
          },
          remediationHints: { type: "array", items: { type: "string" } },
          error: { type: ["string", "null"] },
        },
        required: [
          "profile",
          "active",
          "network",
          "address",
          "status",
          "accountExists",
          "xlm",
          "hasUsdcTrustline",
          "usdcBalance",
          "warnings",
          "remediationHints",
          "error",
        ],
      },
    },
  },
  required: [
    "schema",
    "checkedAt",
    "network",
    "horizonUrl",
    "thresholds",
    "concurrency",
    "summary",
    "profiles",
  ],
} as const;

const LEASE_RENEW_SUCCESS_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", const: "success" },
    operation: { type: "string", const: "renew-lease" },
    resourceId: { type: "string" },
    tier: { type: "string", enum: ["hour", "day", "week"] },
    holder: { type: "string" },
    priceUsdc: { type: "string" },
    paymentTxHash: { type: "string" },
    paymentExplorerUrl: { type: ["string", "null"] },
    lease: LEASE_VIEW_SCHEMA,
    expiresAtEstimate: { type: ["string", "null"] },
  },
  required: ["status", "operation", "resourceId", "tier", "priceUsdc", "paymentTxHash", "lease"],
} as const;

export const LEASE_QUOTE_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [
    {
      type: "object",
      properties: {
        status: { type: "string", const: "success" },
        source: { type: "string" },
        resourceId: { type: "string" },
        tier: { type: "string", enum: ["hour", "day", "week"] },
        creator: { type: "string" },
        priceStroops: { type: "string" },
        priceUsdc: { type: "string" },
        durationLedgers: { type: "integer" },
        network: { type: "string" },
        contract: { type: "string" },
        usdcContract: { type: "string" },
        next: { type: "string" },
      },
      required: ["status", "resourceId", "tier", "priceStroops", "priceUsdc", "durationLedgers"],
    },
    TEXT_RESULT_SCHEMA,
  ],
} as const;

export const LEASE_RENEW_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [LEASE_RENEW_SUCCESS_SCHEMA, DRY_RUN_SCHEMA, TEXT_RESULT_SCHEMA],
} as const;

export const LEASE_LIST_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [
    {
      type: "object",
      properties: {
        status: { type: "string", const: "success" },
        source: { type: "string" },
        holder: { type: "string" },
        contract: { type: "string" },
        network: { type: "string" },
        currentLedger: { type: ["integer", "null"] },
        leases: {
          type: "array",
          items: {
            ...LEASE_VIEW_SCHEMA,
            properties: {
              ...LEASE_VIEW_SCHEMA.properties,
              active: { type: "boolean" },
              expiresAtEstimate: { type: ["string", "null"] },
            },
          },
        },
        nextCursor: { type: ["integer", "null"] },
      },
      required: ["status", "holder", "leases", "nextCursor"],
    },
    TEXT_RESULT_SCHEMA,
  ],
} as const;

export const REFUND_INSPECT_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [
    {
      type: "object",
      properties: {
        status: { type: "string", const: "success" },
        source: { type: "string" },
        paymentReceiptId: { type: "string" },
        resourceId: { type: "string" },
        payer: { type: "string" },
        paymentState: { type: "string" },
        amountUsdc: { type: "string" },
        refundedUsdc: { type: "string" },
        remainingRefundableUsdc: { type: "string" },
        refundDeadlineLedger: { type: ["integer", "null"] },
        currentLedger: { type: ["integer", "null"] },
        refundWindow: { type: "string", enum: ["open", "closed", "unknown"] },
        deadlineError: { type: ["string", "null"] },
        refund: { type: ["object", "null"] },
        refundLookupError: { type: ["string", "null"] },
        contract: { type: "string" },
        network: { type: "string" },
      },
      required: ["status", "paymentReceiptId", "remainingRefundableUsdc", "refundWindow"],
    },
    TEXT_RESULT_SCHEMA,
  ],
} as const;

export const REFUND_RECORD_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [
    {
      type: "object",
      properties: {
        status: { type: "string", const: "success" },
        operation: { type: "string", const: "refund-record" },
        mode: { type: "string", enum: ["creator", "admin"] },
        refundId: { type: "string" },
        paymentReceiptId: { type: "string" },
        resourceId: { type: "string" },
        recipient: { type: "string" },
        amountUsdc: { type: "string" },
        refundTxHash: { type: "string" },
        refundExplorerUrl: { type: ["string", "null"] },
        reasonHash: { type: "string" },
        reasonStoredOnChain: { type: "boolean", const: false },
        remainingAfterUsdc: { type: "string" },
        network: { type: "string" },
      },
      required: [
        "status",
        "operation",
        "mode",
        "refundId",
        "amountUsdc",
        "refundTxHash",
        "reasonHash",
      ],
    },
    DRY_RUN_SCHEMA,
    TEXT_RESULT_SCHEMA,
  ],
} as const;

export const GOVERNANCE_STATUS_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [
    {
      type: "object",
      properties: {
        status: { type: "string", const: "success" },
        source: { type: "string" },
        contract: { type: "string" },
        network: { type: "string" },
        currentLedger: { type: ["integer", "null"] },
        admin: { type: ["string", "null"] },
        recoveryAdmin: { type: ["string", "null"] },
        pendingAdmin: {
          type: ["object", "null"],
          properties: {
            address: { type: "string" },
            expiryLedger: { type: ["integer", "null"] },
            expiresInLedgers: { type: ["integer", "null"] },
            expiresAtEstimate: { type: ["string", "null"] },
          },
          required: ["address"],
        },
        pause: {
          type: "object",
          properties: {
            paused: { type: "boolean" },
            paymentsPaused: { type: "boolean" },
            pauseUntil: { type: ["integer", "null"] },
            pauseUntilIso: { type: ["string", "null"] },
            indefinite: { type: "boolean" },
            remainingSeconds: { type: ["integer", "null"] },
          },
          required: ["paused", "paymentsPaused"],
        },
        roles: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: {
              members: { type: "array", items: { type: "string" } },
              complete: { type: "boolean" },
            },
            required: ["members", "complete"],
          },
        },
        contractNote: { type: "string" },
      },
      required: ["status", "pause", "roles"],
    },
    TEXT_RESULT_SCHEMA,
  ],
} as const;

export const GOVERNANCE_WRITE_OUTPUT_SCHEMA = {
  type: "object",
  oneOf: [
    {
      type: "object",
      properties: {
        status: { type: "string", const: "success" },
        operation: { type: "string" },
        adminWallet: { type: "string" },
      },
      required: ["status", "operation", "adminWallet"],
    },
    {
      type: "object",
      properties: {
        mode: { type: "string", const: "dry-run" },
        operation: { type: "string" },
        preview: { type: "object" },
      },
      required: ["mode", "operation", "preview"],
    },
    TEXT_RESULT_SCHEMA,
  ],
} as const;
