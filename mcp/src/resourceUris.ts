/**
 * Live MCP resource URIs for MindVault (#426).
 *
 * Pure helpers, with no I/O and no runtime imports, so the URI grammar, the
 * redaction rules and the change detection can be unit-tested directly:
 *
 *   mindvault://resource/{id}      one catalog entry's public metadata (template)
 *   mindvault://wallet/active      active wallet: public key and balances only
 *   mindvault://receipts/recent    most recent local purchase receipts
 *   mindvault://catalog/summary    catalog size and a sample of entries
 *   mindvault://server/metadata    existing server metadata (unchanged)
 */

export const RESOURCE_TEMPLATE_URI = "mindvault://resource/{id}";
export const RESOURCE_URI_PREFIX = "mindvault://resource/";
export const WALLET_ACTIVE_URI = "mindvault://wallet/active";
export const RECEIPTS_RECENT_URI = "mindvault://receipts/recent";
export const CATALOG_SUMMARY_URI = "mindvault://catalog/summary";

/** How many receipts `mindvault://receipts/recent` returns. */
export const RECENT_RECEIPTS_LIMIT = 20;
/** How many catalog entries `mindvault://catalog/summary` samples. */
export const CATALOG_SAMPLE_LIMIT = 10;

/** Catalog ids: opaque identifiers from the registry. No slashes, query characters or traversal. */
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

export type MindvaultUri =
  | { kind: "catalog-item"; id: string }
  | { kind: "wallet-active" }
  | { kind: "receipts-recent" }
  | { kind: "catalog-summary" }
  | { kind: "invalid"; reason: string };

function invalid(reason: string): MindvaultUri {
  return { kind: "invalid", reason };
}

/** Build the URI for a catalog entry. */
export function resourceUri(id: string): string {
  return `${RESOURCE_URI_PREFIX}${id}`;
}

/**
 * Parse a MindVault resource URI. Every rejection carries a reason that names
 * the accepted forms, so a client can correct itself without guessing.
 */
export function parseMindvaultUri(uri: unknown): MindvaultUri {
  if (typeof uri !== "string" || uri.length === 0) {
    return invalid("Resource URI must be a non-empty string.");
  }
  if (uri === WALLET_ACTIVE_URI) return { kind: "wallet-active" };
  if (uri === RECEIPTS_RECENT_URI) return { kind: "receipts-recent" };
  if (uri === CATALOG_SUMMARY_URI) return { kind: "catalog-summary" };
  if (uri.startsWith(RESOURCE_URI_PREFIX)) {
    const id = uri.slice(RESOURCE_URI_PREFIX.length);
    if (!ID_PATTERN.test(id) || /^\.+$/.test(id)) {
      return invalid(
        `Invalid resource id in ${uri}: must be 1–128 characters from letters, digits, '_', '.', ':' or '-'.`,
      );
    }
    return { kind: "catalog-item", id };
  }
  return invalid(
    `Unknown MindVault resource URI: ${uri}. Use ${RESOURCE_TEMPLATE_URI}, ${WALLET_ACTIVE_URI}, ${RECEIPTS_RECENT_URI}, or ${CATALOG_SUMMARY_URI}.`,
  );
}

// ── Redaction ────────────────────────────────────────────────────────────────

/**
 * The wallet view served at `mindvault://wallet/active`. Built field by field
 * from an allow-list, so a secret key or API key that happens to sit on the
 * wallet object can never reach the output.
 */
export interface ActiveWalletView {
  publicKey: string | null;
}

export function walletView(wallet: { publicKey?: unknown } | null | undefined): ActiveWalletView {
  const publicKey = typeof wallet?.publicKey === "string" ? wallet.publicKey : null;
  return { publicKey };
}

/** Receipt fields exposed by `mindvault://receipts/recent`. No profile names, no receipt refs. */
export interface RecentReceiptView {
  resourceId: string;
  title: string | null;
  amount: string;
  network: string;
  timestamp: string;
  txHash: string | null;
}

export function recentReceiptsView(
  receipts: ReadonlyArray<{
    resourceId: string;
    title?: string;
    amount: string;
    network: string;
    timestamp: string;
    txHash: string | null;
  }>,
  limit: number = RECENT_RECEIPTS_LIMIT,
): RecentReceiptView[] {
  return receipts.slice(0, Math.max(0, limit)).map((r) => ({
    resourceId: r.resourceId,
    title: r.title ?? null,
    amount: r.amount,
    network: r.network,
    timestamp: r.timestamp,
    txHash: r.txHash,
  }));
}

// ── Catalog summary ──────────────────────────────────────────────────────────

export interface CatalogSummaryView {
  count: number;
  verified: number;
  sample: Array<{ id: string; title: string | null }>;
}

/** Summarize catalog entries. Counts and a short sample only; no descriptions or access URLs. */
export function catalogSummaryView(items: unknown[]): CatalogSummaryView {
  const records = items.filter(
    (i): i is Record<string, unknown> => typeof i === "object" && i !== null,
  );
  return {
    count: records.length,
    verified: records.filter((r) => r.verificationStatus === "verified").length,
    sample: records.slice(0, CATALOG_SAMPLE_LIMIT).map((r) => ({
      id: typeof r.id === "string" ? r.id : String(r.id ?? ""),
      title: typeof r.title === "string" ? r.title : null,
    })),
  };
}

// ── Change detection ─────────────────────────────────────────────────────────

/** Fields whose change produces `notifications/resources/updated`. */
export const WATCHED_FIELDS = [
  "title",
  "description",
  "price",
  "verificationStatus",
  "listed",
  "resourceType",
] as const;

export type WatchedField = (typeof WATCHED_FIELDS)[number];
export type WatchedState = Record<WatchedField, unknown>;

/** Keep only watched fields from a metadata payload. Everything else is dropped. */
export function pickWatchedState(meta: unknown): WatchedState {
  const record = (meta ?? {}) as Record<string, unknown>;
  const state = {} as WatchedState;
  for (const field of WATCHED_FIELDS) {
    state[field] = record[field] ?? null;
  }
  return state;
}

export interface WatchedChange {
  field: WatchedField;
  oldValue: unknown;
  newValue: unknown;
}

/** Fields that differ between two watched states. */
export function diffWatchedState(prev: WatchedState, next: WatchedState): WatchedChange[] {
  const changes: WatchedChange[] = [];
  for (const field of WATCHED_FIELDS) {
    if (JSON.stringify(prev[field]) !== JSON.stringify(next[field])) {
      changes.push({ field, oldValue: prev[field], newValue: next[field] });
    }
  }
  return changes;
}
