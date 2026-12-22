/**
 * Soroban RPC failover configuration — issue #588.
 *
 * `SOROBAN_RPC_URL` names exactly one endpoint. When that endpoint is down,
 * rate-limiting, or simply slow enough to blow the request budget, every
 * on-chain tool in the server fails — registry lookups, transaction status,
 * consistency checks — even though other public RPC providers are serving the
 * same network perfectly well. Retrying, which the server already does, does
 * not help: it retries the same dead host.
 *
 * This module lets an operator configure a list of endpoints and tries them in
 * order. Three things make that safe rather than merely hopeful:
 *
 * **Only transport failures fail over.** A connection error, a 5xx, a 429 or a
 * timeout means "this host cannot answer" and is worth asking someone else. A
 * 400 means the *request* is wrong; asking a second host produces the same 400
 * more slowly, so it is returned immediately.
 *
 * **A failed endpoint is parked, not blacklisted.** After a failure an endpoint
 * is skipped for a cooldown window and then quietly tried again, so a provider
 * that recovers is used again without a restart, and one that is flapping is
 * not hammered.
 *
 * **The order is deterministic.** Healthy endpoints are tried fastest first,
 * by a smoothed latency measured from real successful calls; endpoints with no
 * samples yet keep their configured order. No random or round-robin pick, so
 * reproducing a problem does not depend on luck of the draw. Each endpoint
 * has a circuit breaker: after a failure it is skipped for the cooldown, then
 * a half-open probe decides whether it rejoins rotation.
 *
 * Pure and injectable (clock, request function) so the behaviour is testable
 * without real endpoints or real waiting.
 */

import { normalizeUsdcBalanceToStroops, stroopsToUsdc } from "./usdcAmount.js";

/** Environment variables controlling failover. */
export const RPC_FAILOVER_ENV_VARS = {
  /** Comma-separated endpoint list, highest priority first. */
  endpoints: "MINDVAULT_SOROBAN_RPC_URLS",
  /** How long a failed endpoint is skipped, in milliseconds. */
  cooldownMs: "MINDVAULT_RPC_FAILOVER_COOLDOWN_MS",
  /** Cap on endpoints tried for a single call. */
  maxAttempts: "MINDVAULT_RPC_FAILOVER_MAX_ATTEMPTS",
} as const;

/** 30s: long enough to ride out a deploy, short enough to recover promptly. */
export const DEFAULT_COOLDOWN_MS = 30_000;

/** 0 means "try every configured endpoint". */
export const DEFAULT_MAX_ATTEMPTS = 0;

export interface FailoverConfig {
  /** Endpoints in priority order. Always at least one entry. */
  endpoints: string[];
  cooldownMs: number;
  /** 0 = unlimited (bounded by the endpoint count regardless). */
  maxAttempts: number;
}

/** HTTP statuses that mean "this host cannot answer right now". */
const FAILOVER_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export function isFailoverStatus(status: number): boolean {
  return FAILOVER_STATUSES.has(status);
}

/**
 * Whether a thrown error justifies trying the next endpoint.
 *
 * Network-level failures and timeouts do; anything else is assumed to be the
 * caller's problem and is surfaced as-is.
 */
export function isFailoverError(error: unknown): boolean {
  if (error instanceof Error) {
    // RequestTimeoutError from httpTimeout.ts reports name "TimeoutError".
    if (error.name === "TimeoutError" || error.name === "AbortError") return true;
    const code = (error as NodeJS.ErrnoException).code;
    if (
      code === "ECONNREFUSED" ||
      code === "ECONNRESET" ||
      code === "ENOTFOUND" ||
      code === "EAI_AGAIN" ||
      code === "ETIMEDOUT" ||
      code === "EPIPE"
    ) {
      return true;
    }
    // node-fetch and undici wrap transport failures in a generic TypeError.
    if (error.name === "FetchError" || error.name === "TypeError") return true;
    if (error.cause !== undefined && error.cause !== null) return isFailoverError(error.cause);
  }
  return false;
}

/**
 * Split a configured endpoint list.
 *
 * Comma- or whitespace-separated, blanks dropped, duplicates removed while
 * keeping first position — a list that names the same host twice should not
 * make it two independent attempts.
 */
export function parseEndpointList(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const endpoints: string[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    const url = part.trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    endpoints.push(url);
  }
  return endpoints;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}

/**
 * Resolve the failover configuration.
 *
 * `MINDVAULT_SOROBAN_RPC_URLS` wins when set; otherwise the single
 * `SOROBAN_RPC_URL` (or the network preset behind it) is used as a
 * one-endpoint list, so an operator who has configured nothing gets exactly
 * today's behaviour.
 *
 * When both are set, the single URL is promoted to the front of the list if it
 * is not already present — an operator who pinned a primary and then added
 * alternates should not silently lose the pin.
 */
export function resolveFailoverConfig(
  env: NodeJS.ProcessEnv,
  fallbackEndpoint: string,
): FailoverConfig {
  const listed = parseEndpointList(env[RPC_FAILOVER_ENV_VARS.endpoints]);
  const single = env.SOROBAN_RPC_URL?.trim();

  let endpoints: string[];
  if (listed.length === 0) {
    endpoints = [single || fallbackEndpoint];
  } else if (single && !listed.includes(single)) {
    endpoints = [single, ...listed];
  } else {
    endpoints = listed;
  }

  return {
    endpoints,
    cooldownMs: parseNonNegativeInt(env[RPC_FAILOVER_ENV_VARS.cooldownMs], DEFAULT_COOLDOWN_MS),
    maxAttempts: parseNonNegativeInt(env[RPC_FAILOVER_ENV_VARS.maxAttempts], DEFAULT_MAX_ATTEMPTS),
  };
}

/** One endpoint attempt, for logging and diagnostics. */
export interface FailoverAttempt {
  endpoint: string;
  outcome: "success" | "status" | "error" | "skipped";
  status?: number;
  error?: unknown;
}

/** A USDC balance read normalized to canonical 7-decimal units across Soroban and Horizon (#219). */
export interface NormalizedUsdcBalanceResult {
  /** Canonical 7-decimal USDC string (e.g. `"12.5000000"`). */
  usdc: string;
  /** Equivalent integer stroops at Stellar's 7-decimal precision (`10^7` per USDC). */
  stroops: bigint;
  /** Which backend produced the reading. */
  source: "soroban" | "horizon";
  /** Endpoint URL that answered (Soroban RPC URL or Horizon URL). */
  endpoint: string;
  /** True when all Soroban RPC endpoints failed and Horizon answered instead. */
  usedHorizonFallback: boolean;
  /** Soroban RPC attempts performed before answering or falling back. */
  attempts: FailoverAttempt[];
}

/** Raised when every endpoint has been tried and none could answer. */
export class AllEndpointsFailedError extends Error {
  readonly attempts: FailoverAttempt[];

  constructor(attempts: FailoverAttempt[], lastError?: unknown) {
    const tried = attempts.map((a) => a.endpoint).join(", ");
    super(
      `All ${attempts.length} Soroban RPC endpoint(s) failed (${tried}). ` +
        `Check connectivity or configure alternates with ${RPC_FAILOVER_ENV_VARS.endpoints}.`,
    );
    this.name = "AllEndpointsFailedError";
    this.attempts = attempts;
    if (lastError !== undefined) this.cause = lastError;
  }
}

/**
 * Tracks endpoint health and runs a request against the first healthy one.
 *
 * State is per-instance and in-memory: one server process shares its view of
 * which providers are struggling across every tool call it makes.
 */
/** Circuit-breaker state of one endpoint. */
export type BreakerState = "closed" | "open" | "half-open";

/** Point-in-time health of one endpoint, for diagnostics and metrics. */
export interface EndpointHealth {
  endpoint: string;
  state: BreakerState;
  /** Exponentially weighted moving average of successful call latency, ms. Null until the first success. */
  ewmaLatencyMs: number | null;
  requests: number;
  failures: number;
  /** failures / requests, 0 when no requests have been made. */
  errorRate: number;
  consecutiveFailures: number;
}

interface MutableEndpointHealth {
  ewmaLatencyMs: number | null;
  requests: number;
  failures: number;
  consecutiveFailures: number;
}

/** Weight given to the newest latency sample. Higher reacts faster, lower smooths spikes. */
export const LATENCY_EWMA_ALPHA = 0.3;

export class RpcFailover {
  readonly config: FailoverConfig;

  private readonly now: () => number;
  /** endpoint -> epoch ms before which it is skipped (breaker open). */
  private readonly parkedUntil = new Map<string, number>();
  private readonly health = new Map<string, MutableEndpointHealth>();

  constructor(config: FailoverConfig, now: () => number = Date.now) {
    if (config.endpoints.length === 0) {
      throw new Error("RpcFailover requires at least one endpoint");
    }
    this.config = config;
    this.now = now;
  }

  /** Endpoints in priority order. */
  get endpoints(): string[] {
    return [...this.config.endpoints];
  }

  /** Whether an endpoint is currently inside its cooldown window (breaker open). */
  isParked(endpoint: string): boolean {
    return this.breakerState(endpoint) === "open";
  }

  /**
   * Circuit-breaker state. `open` while the cooldown runs; `half-open` once it
   * has elapsed but the endpoint has not answered since it tripped, so the next
   * request (or probe) is a trial; `closed` otherwise.
   */
  breakerState(endpoint: string): BreakerState {
    const until = this.parkedUntil.get(endpoint);
    if (until === undefined) return "closed";
    return this.now() < until ? "open" : "half-open";
  }

  /** Park an endpoint for the configured cooldown. */
  park(endpoint: string): void {
    if (this.config.cooldownMs > 0) {
      this.parkedUntil.set(endpoint, this.now() + this.config.cooldownMs);
    }
  }

  /** Clear an endpoint's cooldown — it answered. */
  private revive(endpoint: string): void {
    this.parkedUntil.delete(endpoint);
  }

  private healthOf(endpoint: string): MutableEndpointHealth {
    let entry = this.health.get(endpoint);
    if (!entry) {
      entry = { ewmaLatencyMs: null, requests: 0, failures: 0, consecutiveFailures: 0 };
      this.health.set(endpoint, entry);
    }
    return entry;
  }

  /** Record a successful call: updates latency, resets the failure streak, closes the breaker. */
  recordSuccess(endpoint: string, latencyMs?: number): void {
    const entry = this.healthOf(endpoint);
    entry.requests += 1;
    entry.consecutiveFailures = 0;
    if (latencyMs !== undefined && Number.isFinite(latencyMs) && latencyMs >= 0) {
      entry.ewmaLatencyMs =
        entry.ewmaLatencyMs === null
          ? latencyMs
          : LATENCY_EWMA_ALPHA * latencyMs + (1 - LATENCY_EWMA_ALPHA) * entry.ewmaLatencyMs;
    }
    this.revive(endpoint);
  }

  /** Record a failed call and trip the breaker for the cooldown window. */
  recordFailure(endpoint: string): void {
    const entry = this.healthOf(endpoint);
    entry.requests += 1;
    entry.failures += 1;
    entry.consecutiveFailures += 1;
    this.park(endpoint);
  }

  /** Health of every configured endpoint, in priority order. */
  healthSnapshot(): EndpointHealth[] {
    return this.config.endpoints.map((endpoint) => {
      const entry = this.health.get(endpoint);
      const requests = entry?.requests ?? 0;
      const failures = entry?.failures ?? 0;
      return {
        endpoint,
        state: this.breakerState(endpoint),
        ewmaLatencyMs: entry?.ewmaLatencyMs ?? null,
        requests,
        failures,
        errorRate: requests === 0 ? 0 : failures / requests,
        consecutiveFailures: entry?.consecutiveFailures ?? 0,
      };
    });
  }

  /**
   * Probe every half-open endpoint once. A passing probe closes its breaker so
   * it rejoins rotation; a failing one re-trips it for another cooldown. Probes
   * run concurrently and never throw.
   */
  async probeTripped(probe: (endpoint: string) => Promise<boolean>): Promise<string[]> {
    const due = this.config.endpoints.filter((e) => this.breakerState(e) === "half-open");
    const results = await Promise.all(
      due.map(async (endpoint) => {
        let ok = false;
        try {
          ok = await probe(endpoint);
        } catch {
          ok = false;
        }
        if (ok) this.recordSuccess(endpoint);
        else this.recordFailure(endpoint);
        return ok ? endpoint : null;
      }),
    );
    return results.filter((e): e is string => e !== null);
  }

  /**
   * Run `probeTripped` on an interval in the background. Returns a function that
   * stops the schedule. The timer is unref'd so it never keeps the process alive.
   */
  startProbing(
    probe: (endpoint: string) => Promise<boolean>,
    intervalMs: number = this.config.cooldownMs || DEFAULT_COOLDOWN_MS,
  ): () => void {
    const timer = setInterval(() => {
      void this.probeTripped(probe);
    }, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  /**
   * The endpoint a new request should prefer: the first that is not parked.
   *
   * When every endpoint is parked the primary is returned anyway. Refusing to
   * make a call because the whole world was recently unhealthy would turn a
   * transient outage into a self-inflicted one.
   */
  preferredEndpoint(): string {
    return this.attemptOrder()[0] ?? this.config.endpoints[0];
  }

  /**
   * The order this call will try: healthy endpoints first, lowest measured
   * latency first. Endpoints with no latency sample yet keep their configured
   * position and sort after measured ones, so a fresh process starts in
   * priority order.
   */
  attemptOrder(): string[] {
    const latencyOf = (e: string) => this.health.get(e)?.ewmaLatencyMs ?? Infinity;
    const healthy = this.config.endpoints
      .map((endpoint, index) => ({ endpoint, index, latency: latencyOf(endpoint) }))
      .filter(({ endpoint }) => !this.isParked(endpoint))
      .sort((a, b) =>
        a.latency !== b.latency ? (a.latency < b.latency ? -1 : 1) : a.index - b.index,
      )
      .map(({ endpoint }) => endpoint);
    const parked = this.config.endpoints.filter((e) => this.isParked(e));
    // Parked endpoints stay on the end rather than being dropped: if every
    // healthy host fails mid-call, a parked one is still better than nothing.
    const order = [...healthy, ...parked];
    const limit = this.config.maxAttempts > 0 ? this.config.maxAttempts : order.length;
    return order.slice(0, limit);
  }

  /**
   * Run `send` against each endpoint until one answers.
   *
   * `send` receives the endpoint URL and returns whatever the caller needs; a
   * `Response`-shaped result is inspected for a failover-worthy status, so an
   * HTTP 503 advances to the next host rather than being handed back as a
   * successful call.
   */
  async run<T extends { status?: number }>(
    send: (endpoint: string) => Promise<T>,
    onAttempt?: (attempt: FailoverAttempt) => void,
  ): Promise<T> {
    const order = this.attemptOrder();
    const attempts: FailoverAttempt[] = [];
    let lastError: unknown;

    for (const endpoint of order) {
      const started = this.now();
      try {
        const result = await send(endpoint);
        const status = typeof result?.status === "number" ? result.status : undefined;

        if (status !== undefined && isFailoverStatus(status)) {
          this.recordFailure(endpoint);
          const attempt: FailoverAttempt = { endpoint, outcome: "status", status };
          attempts.push(attempt);
          onAttempt?.(attempt);
          lastError = new Error(`${endpoint} returned HTTP ${status}`);
          continue;
        }

        this.recordSuccess(endpoint, this.now() - started);
        const attempt: FailoverAttempt = { endpoint, outcome: "success", status };
        attempts.push(attempt);
        onAttempt?.(attempt);
        return result;
      } catch (error) {
        if (!isFailoverError(error)) {
          // A malformed request fails the same way everywhere; retrying it
          // against three hosts only makes the error slower.
          throw error;
        }
        this.recordFailure(endpoint);
        const attempt: FailoverAttempt = { endpoint, outcome: "error", error };
        attempts.push(attempt);
        onAttempt?.(attempt);
        lastError = error;
      }
    }

    throw new AllEndpointsFailedError(attempts, lastError);
  }

  /**
   * Read a USDC balance via Soroban RPC failover, falling back to Horizon only
   * when every Soroban RPC endpoint fails, and normalize both backends through
   * the single tagged USDC unit boundary (`usdcAmount.ts`) (#219).
   *
   * Soroban RPC returns integer base units (`stroops`, default 7 decimals or
   * an explicit token `decimals` base), while Horizon returns a decimal string
   * (`"12.5000000"`). Rescaling both sides into canonical 7-decimal units at
   * this boundary guarantees a Soroban→Horizon fallback can never silently
   * return a 10x-wrong or 10^7x-wrong balance.
   */
  async runBalanceWithHorizonFallback(input: {
    readSoroban: (
      endpoint: string,
    ) => Promise<
      | { status?: number; stroops: bigint; decimals?: number }
      | { status: number; stroops?: undefined; decimals?: undefined }
    >;
    horizonEndpoint: string;
    readHorizon: (horizonEndpoint: string) => Promise<{ balance: string }>;
    onAttempt?: (attempt: FailoverAttempt) => void;
  }): Promise<NormalizedUsdcBalanceResult> {
    const attempts: FailoverAttempt[] = [];
    let answeredEndpoint = this.config.endpoints[0];

    try {
      const res = await this.run(input.readSoroban, (attempt) => {
        attempts.push(attempt);
        if (attempt.outcome === "success") answeredEndpoint = attempt.endpoint;
        input.onAttempt?.(attempt);
      });
      if (typeof res.stroops !== "bigint") {
        throw new Error(
          `Soroban balance response from ${answeredEndpoint} did not include a bigint stroops balance (status=${res.status ?? "unknown"}).`,
        );
      }
      const stroops = normalizeUsdcBalanceToStroops({
        source: "soroban",
        stroops: res.stroops,
        decimals: res.decimals,
      });
      if (stroops === null) {
        throw new Error(
          `Soroban balance from ${answeredEndpoint} could not be normalized to canonical 7-decimal USDC stroops (decimals=${String(res.decimals)}).`,
        );
      }
      return {
        usdc: stroopsToUsdc(stroops),
        stroops,
        source: "soroban",
        endpoint: answeredEndpoint,
        usedHorizonFallback: false,
        attempts,
      };
    } catch (error) {
      if (!(error instanceof AllEndpointsFailedError)) {
        throw error;
      }
      const horizonRes = await input.readHorizon(input.horizonEndpoint);
      const stroops = normalizeUsdcBalanceToStroops({
        source: "horizon",
        balance: horizonRes.balance,
      });
      if (stroops === null) {
        throw new Error(
          `Horizon fallback balance from ${input.horizonEndpoint} could not be parsed as a valid USDC decimal amount.`,
        );
      }
      return {
        usdc: stroopsToUsdc(stroops),
        stroops,
        source: "horizon",
        endpoint: input.horizonEndpoint,
        usedHorizonFallback: true,
        attempts,
      };
    }
  }
}

/** Compact, operator-facing summary for the network-profile tool. */
export function describeFailover(failover: RpcFailover): string {
  const { endpoints, cooldownMs, maxAttempts } = failover.config;
  if (endpoints.length === 1) return `${endpoints[0]} (no failover configured)`;
  const rendered = endpoints
    .map((endpoint) => (failover.isParked(endpoint) ? `${endpoint} [cooling down]` : endpoint))
    .join(" → ");
  return (
    `${rendered} (cooldown=${cooldownMs}ms, ` +
    `maxAttempts=${maxAttempts > 0 ? maxAttempts : "all"})`
  );
}
