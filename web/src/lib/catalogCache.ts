import type { CatalogFilters } from "../api/resources.js";
import { fetchCatalog } from "../api/resources.js";

export const CACHE_PREFIX = "mindvault-catalog:";
export const SCHEMA_VERSION = 1;
/** Maximum age (in ms) before a cached catalog payload is discarded as expired. */
export const DEFAULT_MAX_AGE_MS = 15 * 60 * 1000;

export interface CatalogFetchResult {
  data: unknown[];
  stale: boolean;
  syncedAt: Date | null;
}

export interface CatalogCacheEntry {
  version: number;
  data: unknown[];
  at: number;
  lastAccessedAt: number;
}

export interface CatalogCacheOptions {
  /** Override max TTL in milliseconds (defaults to DEFAULT_MAX_AGE_MS). */
  maxAgeMs?: number;
  /** Clock provider for deterministic testing (defaults to Date.now). */
  now?: () => number;
}

/**
 * Canonicalize filter objects so logically equivalent filters (different key
 * order, leading/trailing whitespace, empty strings, or default values) share
 * one versioned cache slot.
 */
export function canonicalizeCacheKey(filters?: CatalogFilters): string {
  const normalized: Record<string, string> = {};

  if (filters) {
    const keys = Object.keys(filters).sort();
    for (const key of keys) {
      const raw = (filters as Record<string, unknown>)[key];
      if (raw === undefined || raw === null) continue;
      const trimmed = String(raw).trim();
      if (!trimmed) continue;
      if ((key === "verificationStatus" || key === "resourceType") && trimmed === "all") continue;
      if (key === "sort" && trimmed === "newest") continue;
      normalized[key] = trimmed;
    }
  }

  return `${CACHE_PREFIX}v${SCHEMA_VERSION}:${JSON.stringify(normalized)}`;
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    e.code === 22 ||
    e.code === 1014
  );
}

function isValidCacheEntry(parsed: unknown): parsed is CatalogCacheEntry {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const candidate = parsed as Record<string, unknown>;
  if (candidate.version !== SCHEMA_VERSION) return false;
  if (!Array.isArray(candidate.data)) return false;
  if (typeof candidate.at !== "number" || !Number.isFinite(candidate.at) || candidate.at < 0) {
    return false;
  }
  if (
    candidate.lastAccessedAt !== undefined &&
    (typeof candidate.lastAccessedAt !== "number" || !Number.isFinite(candidate.lastAccessedAt))
  ) {
    return false;
  }
  return true;
}

function getStorage(): Storage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

function safeRemove(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage removal errors.
  }
}

function listCatalogKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k && k.startsWith(CACHE_PREFIX)) {
      keys.push(k);
    }
  }
  return keys;
}

function entrySortTimestamp(storage: Storage, key: string): number {
  try {
    const raw = storage.getItem(key);
    if (!raw) return -Infinity;
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidCacheEntry(parsed)) return -Infinity;
    return parsed.lastAccessedAt ?? parsed.at;
  } catch {
    // Corrupt entries are evicted first.
    return -Infinity;
  }
}

function writeCacheEntry(key: string, entry: CatalogCacheEntry): void {
  const storage = getStorage();
  if (!storage) return;

  const serialized = JSON.stringify(entry);

  try {
    storage.setItem(key, serialized);
    return;
  } catch (err) {
    if (!isQuotaExceededError(err)) {
      return;
    }
  }

  // QuotaExceededError: evict catalog entries in LRU order (corrupt / outdated
  // versions first, then oldest lastAccessedAt) and retry until it fits.
  const candidates = listCatalogKeys(storage)
    .filter((k) => k !== key)
    .map((k) => ({ key: k, ts: entrySortTimestamp(storage, k) }))
    .sort((a, b) => a.ts - b.ts);

  // Also include the target key itself last in case replacing a large entry helps.
  if (storage.getItem(key) !== null) {
    candidates.push({ key, ts: Infinity });
  }

  for (const candidate of candidates) {
    safeRemove(storage, candidate.key);
    try {
      storage.setItem(key, serialized);
      return;
    } catch (retryErr) {
      if (!isQuotaExceededError(retryErr)) {
        return;
      }
    }
  }
}

function readCacheEntry(key: string, nowMs: number, maxAgeMs: number): CatalogCacheEntry | null {
  const storage = getStorage();
  if (!storage) return null;

  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    safeRemove(storage, key);
    return null;
  }

  if (!isValidCacheEntry(parsed)) {
    safeRemove(storage, key);
    return null;
  }

  if (nowMs - parsed.at > maxAgeMs) {
    safeRemove(storage, key);
    return null;
  }

  // Best-effort LRU touch so recently used entries survive eviction longer.
  const touched: CatalogCacheEntry = {
    version: parsed.version,
    data: parsed.data,
    at: parsed.at,
    lastAccessedAt: nowMs,
  };
  try {
    storage.setItem(key, JSON.stringify(touched));
  } catch {
    // Non-fatal: still return the valid cached payload.
  }

  return touched;
}

/**
 * Fetches the public catalog, persisting the last successful response in
 * sessionStorage with schema versioning, TTL expiry, canonicalized keys, and
 * quota-safe LRU eviction so offline / flaky-network views can show valid
 * cached data with a stale indicator.
 */
export async function fetchCatalogWithCache(
  filters?: CatalogFilters,
  options: CatalogCacheOptions = {},
): Promise<CatalogFetchResult> {
  const nowFn = options.now ?? Date.now;
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const key = canonicalizeCacheKey(filters);

  try {
    const data = await fetchCatalog(filters);
    const nowMs = nowFn();
    writeCacheEntry(key, {
      version: SCHEMA_VERSION,
      data,
      at: nowMs,
      lastAccessedAt: nowMs,
    });
    return { data, stale: false, syncedAt: new Date(nowMs) };
  } catch (err) {
    const cached = readCacheEntry(key, nowFn(), maxAgeMs);
    if (cached) {
      return { data: cached.data, stale: true, syncedAt: new Date(cached.at) };
    }
    throw err;
  }
}

/**
 * Removes every cached catalog entry from sessionStorage. Used by recovery
 * flows (e.g. the ErrorBoundary) to purge possibly corrupted cache state.
 * Returns the number of entries removed.
 */
export function clearCatalogCache(): number {
  const storage = getStorage();
  if (!storage) return 0;
  const keys = listCatalogKeys(storage);
  for (const key of keys) {
    safeRemove(storage, key);
  }
  return keys.length;
}
