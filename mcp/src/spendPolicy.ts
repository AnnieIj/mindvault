/**
 * Declarative spend policy for autonomous agents (#419).
 *
 * The flat per-transaction ceiling (`MINDVAULT_MAX_AUTO_PAY_USDC`) stays as it
 * is. This module adds rules an operator can state in a JSON file, set with
 * `MINDVAULT_SPEND_POLICY_FILE`:
 *
 *   {
 *     "maxSinglePurchaseUsdc": "5",
 *     "dailyBudgetUsdc": "20",
 *     "allowedCreators": ["G..."],
 *     "blockedResources": ["cuid2-id"],
 *     "requireVerifiedOnly": true
 *   }
 *
 * Every field is optional. With no file set, nothing changes.
 *
 * Rules are checked in this order, and the first failure wins:
 *   1. blockedResources      denylist; it overrides the allowlist
 *   2. allowedCreators       allowlist; when present, the creator must be listed
 *   3. requireVerifiedOnly   the resource must be verified
 *   4. maxSinglePurchaseUsdc price cap for one purchase
 *   5. dailyBudgetUsdc       rolling 24-hour spend, including this purchase
 *
 * Failures raise {@link PolicyViolationError} with code `POLICY_VIOLATION` and
 * the rule that fired. A broken policy file raises {@link PolicyConfigError}.
 * Both are thrown before any payment is signed, so the caller fails closed.
 */

import { existsSync, readFileSync } from "node:fs";
import { listPurchases, type PurchaseReceipt } from "./purchaseHistory.js";
import { stroopsToUsdc, usdcToStroops } from "./usdcAmount.js";

export const POLICY_VIOLATION = "POLICY_VIOLATION";
export const POLICY_CONFIG_INVALID = "POLICY_CONFIG_INVALID";
export const SPEND_POLICY_FILE_ENV = "MINDVAULT_SPEND_POLICY_FILE";
export const SPEND_WINDOW_MS = 24 * 60 * 60 * 1000;

export const POLICY_RULES = [
  "blockedResources",
  "allowedCreators",
  "requireVerifiedOnly",
  "maxSinglePurchaseUsdc",
  "dailyBudgetUsdc",
] as const;
export type PolicyRule = (typeof POLICY_RULES)[number];

export interface SpendPolicy {
  maxSinglePurchaseUsdc?: string;
  dailyBudgetUsdc?: string;
  allowedCreators?: string[];
  blockedResources?: string[];
  requireVerifiedOnly?: boolean;
}

/** A paid action the policy is asked to judge before any payment is signed. */
export interface SpendCandidate {
  resourceId: string;
  /** Price in USDC decimal form. */
  priceUsdc: string;
  creator?: string | null;
  verified?: boolean | null;
}

export class PolicyViolationError extends Error {
  readonly code = POLICY_VIOLATION;
  constructor(
    readonly rule: PolicyRule,
    detail: string,
  ) {
    super(`${POLICY_VIOLATION} (rule: ${rule}): ${detail} No payment was submitted.`);
    this.name = "PolicyViolationError";
  }
}

export class PolicyConfigError extends Error {
  readonly code = POLICY_CONFIG_INVALID;
  constructor(detail: string) {
    super(`${POLICY_CONFIG_INVALID}: ${detail} No payment was submitted.`);
    this.name = "PolicyConfigError";
  }
}

const STELLAR_ACCOUNT = /^G[A-Z2-7]{55}$/;

function parseUsdcField(key: "maxSinglePurchaseUsdc" | "dailyBudgetUsdc", value: unknown): string {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || usdcToStroops(text) === null) {
    throw new PolicyConfigError(`${key} must be a USDC decimal with at most 7 decimal places.`);
  }
  return text;
}

/**
 * Validate an untrusted parsed policy. Unknown fields are rejected so a typo
 * such as `dailyBudget` cannot silently disable a cap.
 */
export function parseSpendPolicy(raw: unknown): SpendPolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PolicyConfigError("the policy must be a JSON object.");
  }
  const obj = raw as Record<string, unknown>;
  const known: readonly string[] = POLICY_RULES;
  for (const key of Object.keys(obj)) {
    if (!known.includes(key)) {
      throw new PolicyConfigError(`unknown field "${key}".`);
    }
  }

  const policy: SpendPolicy = {};
  if (obj.maxSinglePurchaseUsdc !== undefined) {
    policy.maxSinglePurchaseUsdc = parseUsdcField(
      "maxSinglePurchaseUsdc",
      obj.maxSinglePurchaseUsdc,
    );
  }
  if (obj.dailyBudgetUsdc !== undefined) {
    policy.dailyBudgetUsdc = parseUsdcField("dailyBudgetUsdc", obj.dailyBudgetUsdc);
  }
  if (obj.allowedCreators !== undefined) {
    if (
      !Array.isArray(obj.allowedCreators) ||
      !obj.allowedCreators.every((c) => typeof c === "string" && STELLAR_ACCOUNT.test(c))
    ) {
      throw new PolicyConfigError(
        "allowedCreators must be an array of Stellar account addresses (G…).",
      );
    }
    policy.allowedCreators = [...obj.allowedCreators];
  }
  if (obj.blockedResources !== undefined) {
    if (
      !Array.isArray(obj.blockedResources) ||
      !obj.blockedResources.every((r) => typeof r === "string" && r.length > 0)
    ) {
      throw new PolicyConfigError("blockedResources must be an array of resource ids.");
    }
    policy.blockedResources = [...obj.blockedResources];
  }
  if (obj.requireVerifiedOnly !== undefined) {
    if (typeof obj.requireVerifiedOnly !== "boolean") {
      throw new PolicyConfigError("requireVerifiedOnly must be true or false.");
    }
    policy.requireVerifiedOnly = obj.requireVerifiedOnly;
  }
  return policy;
}

/** Read and validate a policy file. Throws {@link PolicyConfigError} on any problem. */
export function loadSpendPolicy(path: string): SpendPolicy {
  if (!existsSync(path)) {
    throw new PolicyConfigError(`policy file ${path} does not exist.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    throw new PolicyConfigError(`policy file ${path} is not valid JSON.`);
  }
  return parseSpendPolicy(parsed);
}

/**
 * The active policy, or null when `MINDVAULT_SPEND_POLICY_FILE` is unset.
 * A set but unreadable or invalid file throws, so a broken policy never falls
 * back to no policy.
 */
export function resolveSpendPolicy(env: NodeJS.ProcessEnv = process.env): {
  policy: SpendPolicy | null;
  path: string | null;
} {
  const path = env[SPEND_POLICY_FILE_ENV]?.trim();
  if (!path) return { policy: null, path: null };
  return { policy: loadSpendPolicy(path), path };
}

/**
 * Sum of stroops spent in the 24 hours before `now`.
 *
 * A receipt with an unparseable timestamp counts as inside the window, so bad
 * data reduces the budget rather than enlarging it.
 */
export function spentInWindow(receipts: readonly PurchaseReceipt[], now: Date): bigint {
  const cutoff = now.getTime() - SPEND_WINDOW_MS;
  let total = 0n;
  for (const receipt of receipts) {
    const at = Date.parse(receipt.timestamp);
    if (Number.isFinite(at) && at <= cutoff) continue;
    const stroops = usdcToStroops(receipt.amount);
    if (stroops !== null) total += stroops;
  }
  return total;
}

/**
 * Judge a candidate against the policy. Throws {@link PolicyViolationError}
 * for the first rule it fails. Pure: all inputs are passed in.
 */
export function evaluateSpend(
  policy: SpendPolicy,
  candidate: SpendCandidate,
  spentStroops: bigint,
): void {
  if (policy.blockedResources?.includes(candidate.resourceId)) {
    throw new PolicyViolationError(
      "blockedResources",
      `resource "${candidate.resourceId}" is on the denylist.`,
    );
  }

  if (policy.allowedCreators !== undefined) {
    const creator = candidate.creator ?? null;
    if (!creator || !policy.allowedCreators.includes(creator)) {
      throw new PolicyViolationError(
        "allowedCreators",
        creator
          ? `creator ${creator} is not in the allowlist.`
          : "the resource has no creator to check against the allowlist.",
      );
    }
  }

  if (policy.requireVerifiedOnly === true && candidate.verified !== true) {
    throw new PolicyViolationError(
      "requireVerifiedOnly",
      `resource "${candidate.resourceId}" is not verified.`,
    );
  }

  const needsPrice =
    policy.maxSinglePurchaseUsdc !== undefined || policy.dailyBudgetUsdc !== undefined;
  const priceStroops = needsPrice ? usdcToStroops(candidate.priceUsdc) : 0n;
  if (needsPrice && priceStroops === null) {
    throw new PolicyViolationError(
      policy.maxSinglePurchaseUsdc !== undefined ? "maxSinglePurchaseUsdc" : "dailyBudgetUsdc",
      "the price could not be evaluated against the policy.",
    );
  }

  if (policy.maxSinglePurchaseUsdc !== undefined) {
    const cap = usdcToStroops(policy.maxSinglePurchaseUsdc) ?? 0n;
    if ((priceStroops as bigint) > cap) {
      throw new PolicyViolationError(
        "maxSinglePurchaseUsdc",
        `price ${candidate.priceUsdc} USDC exceeds the per-purchase cap of ${policy.maxSinglePurchaseUsdc} USDC.`,
      );
    }
  }

  if (policy.dailyBudgetUsdc !== undefined) {
    const budget = usdcToStroops(policy.dailyBudgetUsdc) ?? 0n;
    if (spentStroops + (priceStroops as bigint) > budget) {
      const remaining = budget > spentStroops ? budget - spentStroops : 0n;
      throw new PolicyViolationError(
        "dailyBudgetUsdc",
        `price ${candidate.priceUsdc} USDC would exceed the rolling 24-hour budget of ${policy.dailyBudgetUsdc} USDC; ${stroopsToUsdc(remaining)} USDC remains.`,
      );
    }
  }
}

/** Whether a resource's verification status counts as verified. */
export function isVerifiedStatus(status: unknown): boolean {
  if (typeof status === "string") return status.toLowerCase() === "verified";
  if (status && typeof status === "object" && "tag" in status) {
    const tag = (status as { tag?: unknown }).tag;
    return typeof tag === "string" && tag.toLowerCase() === "verified";
  }
  return false;
}

/**
 * Load the policy, read the profile's receipts, and judge the candidate. The
 * call is a no-op when no policy file is configured.
 */
export function assertSpendPolicy(
  candidate: SpendCandidate,
  options: { profile: string; env?: NodeJS.ProcessEnv; now?: Date },
): void {
  const { policy } = resolveSpendPolicy(options.env ?? process.env);
  if (!policy) return;
  const now = options.now ?? new Date();
  const receipts = listPurchases({ profile: options.profile });
  evaluateSpend(policy, candidate, spentInWindow(receipts, now));
}

/** Read-only summary for `mindvault_policy_status`. Never throws. */
export function policyStatus(options: {
  profile: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Record<string, unknown> {
  const now = options.now ?? new Date();
  let policy: SpendPolicy | null;
  let path: string | null;
  try {
    ({ policy, path } = resolveSpendPolicy(options.env ?? process.env));
  } catch (err) {
    return {
      enforced: true,
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      note: "Paid tools are blocked until the policy file is fixed.",
    };
  }
  if (!policy) {
    return {
      enforced: false,
      valid: true,
      policyFile: null,
      note: `Set ${SPEND_POLICY_FILE_ENV} to enable a spend policy.`,
    };
  }

  const receipts = listPurchases({ profile: options.profile });
  const spent = spentInWindow(receipts, now);
  const budget =
    policy.dailyBudgetUsdc !== undefined ? usdcToStroops(policy.dailyBudgetUsdc) : null;
  return {
    enforced: true,
    valid: true,
    policyFile: path,
    profile: options.profile,
    windowHours: SPEND_WINDOW_MS / 3_600_000,
    rules: policy,
    spentLast24hUsdc: stroopsToUsdc(spent),
    dailyBudgetUsdc: policy.dailyBudgetUsdc ?? null,
    remainingDailyUsdc:
      budget === null ? null : stroopsToUsdc(budget > spent ? budget - spent : 0n),
  };
}
