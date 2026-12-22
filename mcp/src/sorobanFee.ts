/**
 * Shared fee policy for Soroban submissions (#428).
 *
 * Soroban transactions carry two costs: the classic inclusion fee and the
 * resource fee that `prepareTransaction` derives from simulation. Simulation
 * can under-estimate under load, and base fees can surge between simulate and
 * submit. Either case makes the network reject the transaction with
 * `txInsufficientFee`, or defer it with `TRY_AGAIN_LATER`.
 *
 * This module keeps the policy in one place:
 *
 * - `SOROBAN_FEE_MULTIPLIER` (default 1.2) scales the simulated fee for headroom.
 * - `SOROBAN_MAX_FEE_STROOPS` is a hard cap. A fee is never bid above it, and a
 *   simulated fee already above it is refused rather than submitted.
 * - `SOROBAN_FEE_MAX_ATTEMPTS` bounds how many times a rejected submission is
 *   re-bid with a higher fee.
 *
 * Retries are only made for outcomes where the network did not apply the
 * transaction (`TRY_AGAIN_LATER`, `txInsufficientFee`). Any outcome that might
 * have settled is not retried, so a resubmit cannot pay twice.
 *
 * Kept free of MCP runtime state so it can be unit-tested directly.
 */

import { DEFAULT_MAX_AUTO_FEE_STROOPS } from "./paymentCeiling.js";

export const DEFAULT_SOROBAN_FEE_MULTIPLIER = 1.2;
export const DEFAULT_SOROBAN_FEE_MAX_ATTEMPTS = 3;
const MAX_MULTIPLIER = 10;
const MAX_ATTEMPTS_LIMIT = 10;

export interface SorobanFeePolicy {
  multiplier: number;
  maxFeeStroops: bigint;
  maxAttempts: number;
}

export class SorobanFeeError extends Error {
  readonly code: "SOROBAN_FEE_CAP_EXCEEDED" | "SOROBAN_FEE_CONFIG_INVALID";

  constructor(code: SorobanFeeError["code"], message: string) {
    super(message);
    this.name = "SorobanFeeError";
    this.code = code;
  }
}

/** Error codes that mean the network did not apply the transaction. */
const RETRYABLE_CODES: ReadonlySet<string> = new Set(["txInsufficientFee", "TRY_AGAIN_LATER"]);

/** True when a submission outcome is safe to re-bid with a higher fee. */
export function isRetryableSubmitOutcome(outcome: {
  status?: string;
  errorCode?: string | null;
}): boolean {
  return (
    RETRYABLE_CODES.has(outcome.status ?? "") ||
    (outcome.errorCode !== undefined &&
      outcome.errorCode !== null &&
      RETRYABLE_CODES.has(outcome.errorCode))
  );
}

/** Read the policy from env. Invalid values throw so a typo never silently uncaps fees. */
export function resolveSorobanFeePolicy(env: NodeJS.ProcessEnv = process.env): SorobanFeePolicy {
  const multiplierRaw = env.SOROBAN_FEE_MULTIPLIER?.trim();
  const multiplier = multiplierRaw ? Number(multiplierRaw) : DEFAULT_SOROBAN_FEE_MULTIPLIER;
  if (!Number.isFinite(multiplier) || multiplier < 1 || multiplier > MAX_MULTIPLIER) {
    throw new SorobanFeeError(
      "SOROBAN_FEE_CONFIG_INVALID",
      `SOROBAN_FEE_MULTIPLIER must be a number from 1 to ${MAX_MULTIPLIER}.`,
    );
  }

  const capRaw = env.SOROBAN_MAX_FEE_STROOPS?.trim() || DEFAULT_MAX_AUTO_FEE_STROOPS;
  if (!/^\d+$/.test(capRaw)) {
    throw new SorobanFeeError(
      "SOROBAN_FEE_CONFIG_INVALID",
      "SOROBAN_MAX_FEE_STROOPS must be a non-negative integer.",
    );
  }

  const attemptsRaw = env.SOROBAN_FEE_MAX_ATTEMPTS?.trim();
  const maxAttempts = attemptsRaw ? Number(attemptsRaw) : DEFAULT_SOROBAN_FEE_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS_LIMIT) {
    throw new SorobanFeeError(
      "SOROBAN_FEE_CONFIG_INVALID",
      `SOROBAN_FEE_MAX_ATTEMPTS must be an integer from 1 to ${MAX_ATTEMPTS_LIMIT}.`,
    );
  }

  return { multiplier, maxFeeStroops: BigInt(capRaw), maxAttempts };
}

/** `fee * multiplier`, rounded up to a whole stroop. */
function scaleFee(fee: bigint, multiplier: number): bigint {
  // Scaling in floating point is exact enough for stroop amounts (far below 2^53).
  return BigInt(Math.ceil(Number(fee) * multiplier));
}

/**
 * Headroom fee for the first submission: the simulated fee scaled by the
 * multiplier, clamped to the cap. A simulated fee already above the cap is
 * refused, since submitting it would exceed the operator's limit.
 */
export function computeHeadroomFee(simulatedFee: bigint, policy: SorobanFeePolicy): bigint {
  if (simulatedFee > policy.maxFeeStroops) {
    throw new SorobanFeeError(
      "SOROBAN_FEE_CAP_EXCEEDED",
      `Simulated Soroban fee ${simulatedFee} stroops exceeds SOROBAN_MAX_FEE_STROOPS (${policy.maxFeeStroops}); refusing to submit.`,
    );
  }
  const scaled = scaleFee(simulatedFee, policy.multiplier);
  return scaled > policy.maxFeeStroops ? policy.maxFeeStroops : scaled;
}

/**
 * Next fee for a re-bid after a retryable rejection. Throws when the cap leaves
 * no room to go higher, so a runaway loop cannot bid above the cap.
 */
export function computeBumpedFee(currentFee: bigint, policy: SorobanFeePolicy): bigint {
  const scaled = scaleFee(currentFee, policy.multiplier);
  const next = scaled > policy.maxFeeStroops ? policy.maxFeeStroops : scaled;
  if (next <= currentFee) {
    throw new SorobanFeeError(
      "SOROBAN_FEE_CAP_EXCEEDED",
      `Soroban fee cannot be raised above ${currentFee} stroops without exceeding SOROBAN_MAX_FEE_STROOPS (${policy.maxFeeStroops}).`,
    );
  }
  return next;
}

export interface FeeAttemptResult<R> {
  result: R;
  attempts: number;
  /** Fee bid on the final attempt, in stroops. */
  feeStroops: bigint;
}

/**
 * Submit with bounded fee bumps. `attempt(fee)` must build, sign and submit
 * the transaction at `fee`, then return the submission outcome. A retryable
 * outcome is re-bid until `maxAttempts` is reached. The last outcome is
 * returned either way, so the caller decides how to report a final rejection.
 */
export async function submitWithFeeRetry<
  R extends { status?: string; errorCode?: string | null },
>(opts: {
  policy: SorobanFeePolicy;
  initialFee: bigint;
  attempt: (feeStroops: bigint) => Promise<R>;
}): Promise<FeeAttemptResult<R>> {
  let fee = opts.initialFee;
  for (let attempts = 1; ; attempts += 1) {
    const result = await opts.attempt(fee);
    const canRetry = attempts < opts.policy.maxAttempts && isRetryableSubmitOutcome(result);
    if (!canRetry) return { result, attempts, feeStroops: fee };
    try {
      fee = computeBumpedFee(fee, opts.policy);
    } catch {
      // No headroom left under the cap: stop and report the rejection itself.
      return { result, attempts, feeStroops: fee };
    }
  }
}
