import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchAgentStatus,
  type AgentActivity,
  type AgentBalance,
  type AgentServiceHealth,
  type AgentStatus,
} from "../api/agent.js";
import { ErrorBanner } from "./ErrorBanner.js";
import { ExplorerLink } from "./ExplorerLink.js";

/**
 * Verification agent status page (issue #221, live diagnostics #388).
 *
 * Surfaces the public `GET /agent/status` feed in the web UI. Polls every
 * 30s while the tab is visible, backs off exponentially after failures, and
 * flags low balances and degraded services with actionable callouts.
 */

export const POLL_INTERVAL_MS = 30_000;
const MAX_BACKOFF_MS = 5 * 60_000;

export type Severity = "healthy" | "warning" | "critical";

/**
 * Minimum balance (in the asset's units) before the callout escalates.
 * Below `critical` is critical; below `warning` is warning.
 */
export const BALANCE_THRESHOLDS: Record<
  AgentBalance["asset"],
  { warning: number; critical: number }
> = {
  XLM: { warning: 5, critical: 1 },
  USDC: { warning: 10, critical: 1 },
};

/** Latency above which a reachable service is still reported as degraded. */
export const LATENCY_THRESHOLDS_MS = { warning: 1_000, critical: 3_000 };

export function balanceSeverity(balance: AgentBalance): Severity {
  const amount = Number(balance.amount);
  // A balance we cannot parse is treated as critical: we cannot confirm funding.
  if (!Number.isFinite(amount)) return "critical";
  const { warning, critical } = BALANCE_THRESHOLDS[balance.asset];
  if (amount < critical) return "critical";
  if (amount < warning) return "warning";
  return "healthy";
}

export function serviceSeverity(service: AgentServiceHealth): Severity {
  if (!service.reachable) return "critical";
  if (service.latencyMs === null) return "warning";
  if (service.latencyMs >= LATENCY_THRESHOLDS_MS.critical) return "critical";
  if (service.latencyMs >= LATENCY_THRESHOLDS_MS.warning) return "warning";
  return "healthy";
}

/** Delay before the next poll: the normal interval, doubled per failure, capped. */
export function nextPollDelay(failureCount: number): number {
  if (failureCount === 0) return POLL_INTERVAL_MS;
  return Math.min(POLL_INTERVAL_MS * 2 ** failureCount, MAX_BACKOFF_MS);
}

export function AgentStatusPage() {
  const [snapshot, setSnapshot] = useState<AgentStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [failureCount, setFailureCount] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [tabHidden, setTabHidden] = useState(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );
  const [nextAttemptAt, setNextAttemptAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const inFlight = useRef<AbortController | null>(null);
  const updatedAtRef = useRef<number | null>(null);
  const pollingActive = autoRefresh && !tabHidden;

  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setRefreshing(true);
    try {
      const data = await fetchAgentStatus(controller.signal);
      if (controller.signal.aborted) return;
      const stamp = Date.now();
      updatedAtRef.current = stamp;
      setSnapshot(data);
      setError(null);
      setFailureCount(0);
      setUpdatedAt(stamp);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Failed to load agent status.");
      setFailureCount((count) => count + 1);
    } finally {
      if (!controller.signal.aborted) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, []);

  // Initial load, and abort any request still in flight on unmount.
  useEffect(() => {
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh]);

  // Track tab visibility. Returning to a stale tab refreshes immediately.
  useEffect(() => {
    const onVisibilityChange = () => {
      const hidden = document.hidden;
      setTabHidden(hidden);
      if (!hidden && autoRefresh) {
        const last = updatedAtRef.current;
        if (last === null || Date.now() - last >= POLL_INTERVAL_MS) void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [autoRefresh, refresh]);

  // Schedule the next poll. Re-runs after every success or failure, so the
  // delay always reflects the latest outcome.
  useEffect(() => {
    if (!pollingActive) {
      setNextAttemptAt(null);
      return;
    }
    const delay = nextPollDelay(failureCount);
    setNextAttemptAt(Date.now() + delay);
    const timer = window.setTimeout(() => void refresh(), delay);
    return () => window.clearTimeout(timer);
  }, [pollingActive, failureCount, updatedAt, refresh]);

  // Drive the "next update in Ns" countdown while polling is active.
  useEffect(() => {
    if (nextAttemptAt === null) return;
    setNow(Date.now());
    const ticker = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(ticker);
  }, [nextAttemptAt]);

  const secondsUntilNext =
    nextAttemptAt === null ? null : Math.max(0, Math.ceil((nextAttemptAt - now) / 1_000));

  // ── Loading (first load only) ─────────────────────────────────────────────
  if (loading && snapshot === null) {
    return (
      <div className="mt-8" role="status" aria-busy="true">
        <span className="sr-only">Loading agent status…</span>
        <div className="grid animate-pulse gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-hidden="true">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-gray-100 dark:bg-gray-800" />
          ))}
        </div>
      </div>
    );
  }

  // ── Error with no data to fall back on ────────────────────────────────────
  if (snapshot === null) {
    return (
      <div className="mt-8">
        <ErrorBanner
          message={error ?? "Failed to load agent status."}
          onRetry={() => void refresh()}
        />
      </div>
    );
  }

  const { agent, stats, recentActivity, health } = snapshot;
  const callouts = buildCallouts(health);

  return (
    <section aria-labelledby="agent-heading" className="mt-8 space-y-6">
      {/* ── Refresh controls ───────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-gray-500 dark:text-gray-400">
        <p aria-live="polite">
          {updatedAt !== null && `Last updated ${new Date(updatedAt).toLocaleTimeString()}`}
          {!autoRefresh && " · auto-refresh off"}
          {autoRefresh && tabHidden && " · paused while this tab is in the background"}
          {autoRefresh &&
            !tabHidden &&
            secondsUntilNext !== null &&
            ` · next update in ${secondsUntilNext}s`}
          {failureCount > 0 && ` · ${failureCount} failed attempt${failureCount > 1 ? "s" : ""}`}
        </p>
        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300"
            />
            Auto-refresh (30s)
          </label>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="rounded-lg border border-gray-300 px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800"
          >
            {refreshing ? "Refreshing…" : "Refresh now"}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
        >
          Showing the last successful update. Latest refresh failed: {error}
        </div>
      )}

      {/* ── Warning callouts ───────────────────────────────────────────────── */}
      {callouts.map((c) => (
        <div
          key={c.key}
          role={c.severity === "critical" ? "alert" : "status"}
          className={`rounded-lg border px-4 py-3 text-sm ${
            c.severity === "critical"
              ? "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
              : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
          }`}
        >
          <p className="font-semibold">{c.title}</p>
          <p className="mt-1">{c.action}</p>
        </div>
      ))}

      {/* ── Agent identity ─────────────────────────────────────────────────── */}
      <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2
              id="agent-heading"
              className="text-lg font-semibold text-gray-900 dark:text-gray-100"
            >
              {agent.name}
            </h2>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Owner:{" "}
              <ExplorerLink
                type="account"
                value={agent.walletAddress}
                className="text-gray-600 dark:text-gray-300"
              >
                {agent.walletAddress}
              </ExplorerLink>
            </p>
            <p className="mt-1 text-xs text-gray-400 dark:text-gray-500">
              {agent.network} · {agent.pricePerVerification} {agent.currency} per verification
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
              agent.status === "active"
                ? "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300"
                : "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                agent.status === "active" ? "bg-green-500" : "bg-gray-400"
              }`}
              aria-hidden="true"
            />
            {agent.status}
          </span>
        </div>
      </div>

      {/* ── Stat cards ─────────────────────────────────────────────────────── */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Verifications processed" value={String(stats.totalVerifications)} />
        <StatCard
          label="Approved"
          value={String(stats.verified)}
          accent="text-green-600 dark:text-green-400"
        />
        <StatCard
          label="Rejected"
          value={String(stats.rejected)}
          accent="text-red-600 dark:text-red-400"
        />
        <StatCard
          label="USDC earned"
          value={`${stats.totalEarned}`}
          note={`avg confidence ${stats.avgConfidence}`}
          accent="text-indigo-600 dark:text-indigo-400"
        />
      </div>

      {/* ── Live health: balances and services ─────────────────────────────── */}
      {health ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              Wallet balances
            </h3>
            {health.balances && health.balances.length > 0 ? (
              <ul role="list" className="mt-3 space-y-2">
                {health.balances.map((b) => (
                  <li key={b.asset} className="flex items-center justify-between text-sm">
                    <span className="text-gray-600 dark:text-gray-300">{b.asset}</span>
                    <span className="flex items-center gap-2">
                      <span className="font-mono text-gray-900 dark:text-gray-100">{b.amount}</span>
                      <SeverityBadge severity={balanceSeverity(b)} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-gray-400 dark:text-gray-500">No balances reported.</p>
            )}
          </div>

          <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              Service latency
            </h3>
            {health.services && health.services.length > 0 ? (
              <ul role="list" className="mt-3 space-y-2">
                {health.services.map((s) => (
                  <li key={s.name} className="flex items-center justify-between text-sm">
                    <span className="text-gray-600 dark:text-gray-300">{s.name}</span>
                    <span className="flex items-center gap-2">
                      <span className="font-mono text-gray-900 dark:text-gray-100">
                        {!s.reachable
                          ? "unreachable"
                          : s.latencyMs === null
                            ? "—"
                            : `${s.latencyMs} ms`}
                      </span>
                      <SeverityBadge severity={serviceSeverity(s)} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-gray-400 dark:text-gray-500">No services reported.</p>
            )}
          </div>
        </div>
      ) : (
        <p className="text-xs text-gray-400 dark:text-gray-500">
          This server does not report live balance or service health yet.
        </p>
      )}

      {/* ── Recent activity ────────────────────────────────────────────────── */}
      <div className="rounded-xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <div className="border-b border-gray-200 px-5 py-4 dark:border-gray-700">
          <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
            Recent activity
          </h3>
        </div>
        {recentActivity.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-gray-400 dark:text-gray-500">
            No verifications yet. Activity will appear here once the agent processes its first
            request.
          </p>
        ) : (
          <ul role="list" className="divide-y divide-gray-100 dark:divide-gray-700">
            {recentActivity.map((a) => (
              <ActivityRow key={a.id} activity={a} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

interface Callout {
  key: string;
  severity: Exclude<Severity, "healthy">;
  title: string;
  action: string;
}

function buildCallouts(health: AgentStatus["health"]): Callout[] {
  if (!health) return [];
  const out: Callout[] = [];
  for (const b of health.balances ?? []) {
    const severity = balanceSeverity(b);
    if (severity === "healthy") continue;
    out.push({
      key: `balance-${b.asset}`,
      severity,
      title: `${b.asset} balance ${severity === "critical" ? "critical" : "low"}: ${b.amount} ${b.asset}`,
      action:
        b.asset === "XLM"
          ? "Top up the agent wallet with XLM so it can pay transaction fees."
          : "Top up the agent wallet with USDC so it can keep paying for verifications.",
    });
  }
  for (const s of health.services ?? []) {
    const severity = serviceSeverity(s);
    if (severity === "healthy") continue;
    out.push({
      key: `service-${s.name}`,
      severity,
      title: `${s.name} ${!s.reachable ? "unreachable" : "degraded"}`,
      action: !s.reachable
        ? `Verifications may fail until ${s.name} responds. Check the service status and retry.`
        : `Responses are slow${s.latencyMs !== null ? ` (${s.latencyMs} ms)` : ""}. Expect delays in verification.`,
    });
  }
  return out;
}

function SeverityBadge({ severity }: { severity: Severity }) {
  const styles: Record<Severity, string> = {
    healthy: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
    warning: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
    critical: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
  };
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${styles[severity]}`}>
      {severity}
    </span>
  );
}

function StatCard({
  label,
  value,
  note,
  accent = "text-gray-900 dark:text-gray-100",
}: {
  label: string;
  value: string;
  note?: string;
  accent?: string;
}) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
        {label}
      </p>
      <p className={`mt-1 text-2xl font-bold ${accent}`}>{value}</p>
      {note && <p className="mt-1 text-xs text-gray-400 dark:text-gray-500">{note}</p>}
    </div>
  );
}

function ActivityRow({ activity: a }: { activity: AgentActivity }) {
  return (
    <li className="flex items-center justify-between gap-3 px-5 py-3">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">
          {a.resourceTitle}
        </p>
        <p className="text-xs text-gray-400 dark:text-gray-500">
          {new Date(a.checkedAt).toLocaleString()} · confidence {a.confidence}
        </p>
      </div>
      <span
        className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
          a.isOriginal
            ? "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300"
            : "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300"
        }`}
      >
        {a.isOriginal ? "approved" : "rejected"}
      </span>
    </li>
  );
}
