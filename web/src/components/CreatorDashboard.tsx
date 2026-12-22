import React, { useMemo, useState, useCallback } from "react";
import { useAsync } from "../hooks/useAsync.js";
import { ErrorBanner } from "./ErrorBanner.js";
import { ResourceGridSkeleton } from "./ResourceCardSkeleton.js";
import { ExplorerLink } from "./ExplorerLink.js";
import { fetchMyResources, batchSetPrice } from "../api/resources.js";

export interface DashboardResource {
  id: string;
  title: string;
  price: string;
  resourceType: string;
  walletAddress: string;
  verificationStatus: string;
  onchainStatus: string;
  onchainTxHash?: string;
  listed: boolean;
  accessUrl: string;
  /** Price recorded in the on-chain registry — undefined when not yet registered. */
  onchainPrice?: string;
  /** Creator wallet recorded on-chain — undefined when not yet registered. */
  onchainCreator?: string;
}

export type ListingFilter = "all" | "listed" | "unlisted" | "pending_onchain";

export interface BulkPriceResult {
  succeeded: string[];
  failed: Array<{ id: string; error: string }>;
}

interface Props {
  apiKey: string;
  onEditPrice: (resource: DashboardResource) => void;
  onTransferOwnership: (resource: DashboardResource) => void;
  onRegister: (resource: DashboardResource) => void;
  onBulkPriceUpdate?: (ids: string[], price: string) => Promise<BulkPriceResult>;
}

const needsRegistration = (r: DashboardResource) =>
  r.verificationStatus === "verified" && r.onchainStatus !== "registered";

/** Returns true when the DB price or creator diverges from what is recorded on-chain. */
export const hasDivergence = (r: DashboardResource): boolean => {
  if (r.onchainStatus !== "registered") return false;
  if (r.onchainPrice !== undefined && r.onchainPrice !== r.price) return true;
  if (r.onchainCreator !== undefined && r.onchainCreator !== r.walletAddress) return true;
  return false;
};

const FILTER_LABELS: Record<ListingFilter, string> = {
  all: "All",
  listed: "Listed",
  unlisted: "Unlisted",
  pending_onchain: "Pending on-chain",
};

/**
 * Creator-only view of resources published by the authenticated API key,
 * separate from the public catalog. Surfaces verification, on-chain, price,
 * and listing state, plus entry points into the existing edit-price,
 * transfer-ownership, and register flows (#164).
 *
 * Adds multi-row selection, a bulk price-update bar, listing/on-chain status
 * filter tabs, and DB-vs-on-chain divergence warnings (#386).
 */
export function CreatorDashboard({
  apiKey,
  onEditPrice,
  onTransferOwnership,
  onRegister,
  onBulkPriceUpdate,
}: Props) {
  const { status, data, error, retry } = useAsync<DashboardResource[]>(
    () => fetchMyResources(apiKey),
    [apiKey],
  );

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeFilter, setActiveFilter] = useState<ListingFilter>("all");
  const [bulkPrice, setBulkPrice] = useState("");
  const [bulkStatus, setBulkStatus] = useState<"idle" | "submitting" | "done" | "error">("idle");
  const [bulkResult, setBulkResult] = useState<BulkPriceResult | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);

  const resources = data ?? [];
  const isLoading = status === "idle" || status === "loading";

  const filteredResources = useMemo(() => {
    switch (activeFilter) {
      case "listed":
        return resources.filter((r) => r.listed);
      case "unlisted":
        return resources.filter((r) => !r.listed);
      case "pending_onchain":
        return resources.filter((r) => r.onchainStatus === "pending" || needsRegistration(r));
      default:
        return resources;
    }
  }, [resources, activeFilter]);

  const summary = useMemo(() => {
    const listed = resources.filter((r) => r.listed).length;
    const verified = resources.filter((r) => r.verificationStatus === "verified").length;
    const registered = resources.filter((r) => r.onchainStatus === "registered").length;
    const pendingRegistration = resources.filter(needsRegistration).length;
    const diverged = resources.filter(hasDivergence).length;
    return { total: resources.length, listed, verified, registered, pendingRegistration, diverged };
  }, [resources]);

  const allVisibleSelected =
    filteredResources.length > 0 && filteredResources.every((r) => selectedIds.has(r.id));

  const toggleSelectAll = useCallback(() => {
    if (allVisibleSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        filteredResources.forEach((r) => next.delete(r.id));
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        filteredResources.forEach((r) => next.add(r.id));
        return next;
      });
    }
  }, [allVisibleSelected, filteredResources]);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleFilterChange = useCallback((filter: ListingFilter) => {
    setActiveFilter(filter);
    setSelectedIds(new Set());
  }, []);

  const handleBulkPriceUpdate = useCallback(async () => {
    if (!bulkPrice || selectedIds.size === 0) return;
    setBulkStatus("submitting");
    setBulkResult(null);
    setBulkError(null);
    try {
      const ids = Array.from(selectedIds);
      const updater = onBulkPriceUpdate ?? ((i, p) => batchSetPrice(i, p, apiKey));
      const result = await updater(ids, bulkPrice);
      setBulkResult(result);
      setBulkStatus("done");
    } catch (err) {
      setBulkError(err instanceof Error ? err.message : "Batch price update failed");
      setBulkStatus("error");
    }
  }, [bulkPrice, selectedIds, onBulkPriceUpdate, apiKey]);

  if (isLoading) return <ResourceGridSkeleton count={6} />;

  if (status === "error") {
    return <ErrorBanner message={error ?? "Failed to load your resources."} onRetry={retry} />;
  }

  if (resources.length === 0) {
    return (
      <div className="mt-8 rounded-xl border border-dashed border-gray-200 p-10 text-center text-gray-500 dark:border-gray-700 dark:text-gray-400">
        <p className="text-lg font-medium">No resources yet</p>
        <p className="mt-1 text-sm">Publish a resource to see it show up here.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Summary row */}
      <div className="grid gap-4 sm:grid-cols-4">
        <SummaryStat label="Total resources" value={summary.total} />
        <SummaryStat label="Listed" value={summary.listed} />
        <SummaryStat label="Verified" value={summary.verified} />
        <SummaryStat label="Registered on-chain" value={summary.registered} />
      </div>

      {summary.pendingRegistration > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950">
          <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
            {summary.pendingRegistration} resource{summary.pendingRegistration !== 1 ? "s" : ""}{" "}
            verified but not yet registered on-chain.
          </p>
        </div>
      )}

      {summary.diverged > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-orange-300 bg-orange-50 p-4 dark:border-orange-800 dark:bg-orange-950"
        >
          <p className="text-sm font-medium text-orange-800 dark:text-orange-300">
            ⚠ {summary.diverged} resource{summary.diverged !== 1 ? "s have" : " has"} a DB price or
            creator that differs from the on-chain registry. Buyers may hit 409/503 paywall errors
            until synced.
          </p>
        </div>
      )}

      {/* Filter tabs */}
      <div
        role="tablist"
        aria-label="Filter resources by listing status"
        className="flex gap-1 rounded-xl border border-gray-200 bg-gray-50 p-1 dark:border-gray-700 dark:bg-gray-800/60"
      >
        {(Object.keys(FILTER_LABELS) as ListingFilter[]).map((filter) => (
          <button
            key={filter}
            role="tab"
            aria-selected={activeFilter === filter}
            onClick={() => handleFilterChange(filter)}
            className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              activeFilter === filter
                ? "bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-gray-100"
                : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
            }`}
          >
            {FILTER_LABELS[filter]}
          </button>
        ))}
      </div>

      {/* Bulk action bar — shown only when rows are selected */}
      {selectedIds.size > 0 && (
        <div
          role="region"
          aria-label="Bulk actions"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 dark:border-indigo-800 dark:bg-indigo-950"
        >
          <span className="text-sm font-medium text-indigo-800 dark:text-indigo-300">
            {selectedIds.size} selected
          </span>
          <div className="flex flex-1 items-center gap-2">
            <label htmlFor="bulk-price-input" className="sr-only">
              New price (USDC)
            </label>
            <input
              id="bulk-price-input"
              type="number"
              min="0"
              step="0.01"
              placeholder="New price (USDC)"
              value={bulkPrice}
              onChange={(e) => setBulkPrice(e.target.value)}
              className="w-40 rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-indigo-700 dark:bg-gray-800 dark:text-gray-100"
            />
            <button
              onClick={handleBulkPriceUpdate}
              disabled={!bulkPrice || bulkStatus === "submitting"}
              aria-label={`Apply price ${bulkPrice} to ${selectedIds.size} selected resources`}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {bulkStatus === "submitting" ? "Applying…" : "Apply price"}
            </button>
            <button
              onClick={() => setSelectedIds(new Set())}
              className="text-xs text-indigo-600 hover:underline dark:text-indigo-400"
            >
              Clear selection
            </button>
          </div>
          {bulkStatus === "error" && bulkError && (
            <p role="alert" className="w-full text-xs text-red-600 dark:text-red-400">
              {bulkError}
            </p>
          )}
          {bulkStatus === "done" && bulkResult && (
            <p role="status" className="w-full text-xs text-green-700 dark:text-green-400">
              {bulkResult.succeeded.length} updated
              {bulkResult.failed.length > 0 ? `, ${bulkResult.failed.length} failed` : ""}.
            </p>
          )}
        </div>
      )}

      {/* Owned resource list */}
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
          <thead className="bg-gray-50 dark:bg-gray-900/40">
            <tr>
              <Th>
                <input
                  type="checkbox"
                  aria-label="Select all visible resources"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAll}
                  className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                />
              </Th>
              <Th>Title</Th>
              <Th>Price</Th>
              <Th>Listing</Th>
              <Th>Verification</Th>
              <Th>On-chain</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
            {filteredResources.length === 0 ? (
              <tr>
                <td
                  colSpan={7}
                  className="px-4 py-8 text-center text-sm text-gray-400 dark:text-gray-500"
                >
                  No resources match this filter.
                </td>
              </tr>
            ) : (
              filteredResources.map((r) => {
                const diverged = hasDivergence(r);
                return (
                  <tr
                    key={r.id}
                    className={
                      diverged
                        ? "bg-orange-50 dark:bg-orange-950/30"
                        : selectedIds.has(r.id)
                          ? "bg-indigo-50 dark:bg-indigo-950/20"
                          : undefined
                    }
                  >
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.title}`}
                        checked={selectedIds.has(r.id)}
                        onChange={() => toggleSelect(r.id)}
                        className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <div>
                          <p className="font-medium text-gray-900 dark:text-gray-100">{r.title}</p>
                          <p className="text-xs text-gray-400 dark:text-gray-500">
                            {r.resourceType}
                          </p>
                        </div>
                        {diverged && (
                          <span
                            role="img"
                            aria-label="Price divergence warning"
                            title={`DB: ${r.price} USDC — On-chain: ${r.onchainPrice ?? "?"} USDC`}
                            className="text-sm"
                          >
                            ⚠️
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
                        {r.price} USDC
                      </p>
                      {diverged && r.onchainPrice !== undefined && (
                        <p className="text-xs text-orange-600 dark:text-orange-400">
                          on-chain: {r.onchainPrice} USDC
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge
                        label={r.listed ? "listed" : "unlisted"}
                        tone={r.listed ? "green" : "gray"}
                      />
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge
                        label={r.verificationStatus}
                        tone={
                          r.verificationStatus === "verified"
                            ? "green"
                            : r.verificationStatus === "rejected"
                              ? "red"
                              : "gray"
                        }
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <StatusBadge
                          label={r.onchainStatus === "none" ? "not on-chain" : r.onchainStatus}
                          tone={
                            r.onchainStatus === "registered"
                              ? "indigo"
                              : r.onchainStatus === "failed"
                                ? "red"
                                : r.onchainStatus === "pending"
                                  ? "yellow"
                                  : "gray"
                          }
                        />
                        {r.onchainStatus === "registered" && r.onchainTxHash && (
                          <ExplorerLink
                            type="tx"
                            value={r.onchainTxHash}
                            className="text-xs text-indigo-500 hover:text-indigo-600 dark:text-indigo-400"
                          >
                            ↗
                          </ExplorerLink>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1.5">
                        {diverged && (
                          <button
                            onClick={() => onEditPrice(r)}
                            aria-label={`Sync price for ${r.title}`}
                            className="rounded-lg bg-orange-500 px-2.5 py-1 text-xs font-medium text-white hover:bg-orange-600"
                          >
                            Sync
                          </button>
                        )}
                        {needsRegistration(r) && (
                          <button
                            onClick={() => onRegister(r)}
                            className="rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-medium text-white hover:bg-amber-600"
                          >
                            Register
                          </button>
                        )}
                        <button
                          onClick={() => onEditPrice(r)}
                          className="rounded-lg bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
                        >
                          Edit price
                        </button>
                        <button
                          onClick={() => onTransferOwnership(r)}
                          className="rounded-lg bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
                        >
                          Transfer
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SummaryStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
        {label}
      </p>
      <p className="mt-1 text-2xl font-bold text-gray-900 dark:text-gray-100">{value}</p>
    </div>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
      {children}
    </th>
  );
}

const TONE_CLASSES: Record<string, string> = {
  green: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
  red: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
  yellow: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-300",
  indigo: "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300",
  gray: "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300",
};

function StatusBadge({ label, tone }: { label: string; tone: keyof typeof TONE_CLASSES }) {
  return (
    <span
      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${TONE_CLASSES[tone]}`}
    >
      {label}
    </span>
  );
}
