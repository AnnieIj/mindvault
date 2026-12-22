import { describe, expect, it } from "vitest";
import {
  evaluateSpend,
  isVerifiedStatus,
  parseSpendPolicy,
  PolicyConfigError,
  PolicyViolationError,
  policyStatus,
  POLICY_VIOLATION,
  spentInWindow,
  SPEND_WINDOW_MS,
} from "./spendPolicy.js";
import { serializesStateTool } from "./stateMutex.js";
import { usdcToStroops } from "./usdcAmount.js";
import type { PurchaseReceipt } from "./purchaseHistory.js";

const CREATOR = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

const candidate = (overrides: Partial<Parameters<typeof evaluateSpend>[1]> = {}) => ({
  resourceId: "res-1",
  priceUsdc: "1",
  creator: CREATOR,
  verified: true,
  ...overrides,
});

function receipt(amount: string, at: Date): PurchaseReceipt {
  return {
    resourceId: "r",
    amount,
    network: "stellar:testnet",
    txHash: null,
    timestamp: at.toISOString(),
    receiptRef: null,
  };
}

function violationRule(fn: () => void): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    expect(err).toBeInstanceOf(PolicyViolationError);
    expect((err as PolicyViolationError).code).toBe(POLICY_VIOLATION);
    expect((err as Error).message).toContain(POLICY_VIOLATION);
    return (err as PolicyViolationError).rule;
  }
}

describe("parseSpendPolicy", () => {
  it("accepts every documented field", () => {
    expect(
      parseSpendPolicy({
        maxSinglePurchaseUsdc: "5",
        dailyBudgetUsdc: "20",
        allowedCreators: [CREATOR],
        blockedResources: ["res-x"],
        requireVerifiedOnly: true,
      }),
    ).toEqual({
      maxSinglePurchaseUsdc: "5",
      dailyBudgetUsdc: "20",
      allowedCreators: [CREATOR],
      blockedResources: ["res-x"],
      requireVerifiedOnly: true,
    });
  });

  it("rejects unknown fields so a typo cannot disable a cap", () => {
    expect(() => parseSpendPolicy({ dailyBudget: "20" })).toThrow(PolicyConfigError);
  });

  it("rejects amounts with more than 7 decimals and malformed creators", () => {
    expect(() => parseSpendPolicy({ dailyBudgetUsdc: "1.00000001" })).toThrow(PolicyConfigError);
    expect(() => parseSpendPolicy({ allowedCreators: ["not-an-address"] })).toThrow(
      PolicyConfigError,
    );
    expect(() => parseSpendPolicy({ requireVerifiedOnly: "yes" })).toThrow(PolicyConfigError);
  });
});

describe("evaluateSpend precedence", () => {
  it("denylist wins over the creator allowlist", () => {
    const policy = parseSpendPolicy({ allowedCreators: [CREATOR], blockedResources: ["res-1"] });
    expect(violationRule(() => evaluateSpend(policy, candidate(), 0n))).toBe("blockedResources");
  });

  it("an allowlist rejects creators that are not listed", () => {
    const policy = parseSpendPolicy({ allowedCreators: [OTHER] });
    expect(violationRule(() => evaluateSpend(policy, candidate(), 0n))).toBe("allowedCreators");
  });

  it("requireVerifiedOnly blocks unverified resources before any price rule", () => {
    const policy = parseSpendPolicy({ requireVerifiedOnly: true, maxSinglePurchaseUsdc: "0.1" });
    expect(violationRule(() => evaluateSpend(policy, candidate({ verified: false }), 0n))).toBe(
      "requireVerifiedOnly",
    );
  });

  it("enforces the per-purchase cap", () => {
    const policy = parseSpendPolicy({ maxSinglePurchaseUsdc: "2" });
    expect(violationRule(() => evaluateSpend(policy, candidate({ priceUsdc: "2.5" }), 0n))).toBe(
      "maxSinglePurchaseUsdc",
    );
    expect(
      violationRule(() => evaluateSpend(policy, candidate({ priceUsdc: "2" }), 0n)),
    ).toBeNull();
  });

  it("counts this purchase against the daily budget", () => {
    const policy = parseSpendPolicy({ dailyBudgetUsdc: "10" });
    const spent = usdcToStroops("9")!;
    expect(violationRule(() => evaluateSpend(policy, candidate({ priceUsdc: "2" }), spent))).toBe(
      "dailyBudgetUsdc",
    );
    expect(
      violationRule(() => evaluateSpend(policy, candidate({ priceUsdc: "1" }), spent)),
    ).toBeNull();
  });

  it("fails closed when a price cannot be evaluated against a cap", () => {
    const policy = parseSpendPolicy({ maxSinglePurchaseUsdc: "2" });
    expect(violationRule(() => evaluateSpend(policy, candidate({ priceUsdc: "abc" }), 0n))).toBe(
      "maxSinglePurchaseUsdc",
    );
  });
});

describe("rolling 24-hour window", () => {
  const now = new Date("2026-12-19T12:00:00.000Z");

  it("counts receipts inside the window and drops those at or beyond 24 hours", () => {
    const justInside = new Date(now.getTime() - SPEND_WINDOW_MS + 1000);
    const exactlyAtEdge = new Date(now.getTime() - SPEND_WINDOW_MS);
    const old = new Date(now.getTime() - SPEND_WINDOW_MS - 60_000);
    const total = spentInWindow(
      [receipt("1", justInside), receipt("2", exactlyAtEdge), receipt("4", old)],
      now,
    );
    expect(total).toBe(usdcToStroops("1")!);
  });

  it("frees budget once the oldest receipt rolls out of the window", () => {
    const policy = parseSpendPolicy({ dailyBudgetUsdc: "5" });
    const early = new Date(now.getTime() - 23 * 3_600_000);
    const later = new Date(now.getTime() - 1 * 3_600_000);
    const beforeRollover = spentInWindow([receipt("5", early), receipt("0", later)], now);
    expect(
      violationRule(() => evaluateSpend(policy, candidate({ priceUsdc: "1" }), beforeRollover)),
    ).toBe("dailyBudgetUsdc");
    const afterRollover = new Date(early.getTime() + SPEND_WINDOW_MS + 1000);
    const spentLater = spentInWindow([receipt("5", early), receipt("0", later)], afterRollover);
    expect(
      violationRule(() => evaluateSpend(policy, candidate({ priceUsdc: "1" }), spentLater)),
    ).toBeNull();
  });

  it("counts receipts with unparseable timestamps, so bad data reduces the budget", () => {
    const bad = { ...receipt("3", now), timestamp: "not-a-date" };
    expect(spentInWindow([bad], now)).toBe(usdcToStroops("3")!);
  });
});

describe("policyStatus and helpers", () => {
  it("reports enforced: false when no policy file is configured", () => {
    expect(policyStatus({ profile: "default", env: {} })).toMatchObject({
      enforced: false,
      valid: true,
    });
  });

  it("reports an invalid policy file without throwing", () => {
    const status = policyStatus({
      profile: "default",
      env: { MINDVAULT_SPEND_POLICY_FILE: "/definitely/missing/policy.json" },
    });
    expect(status).toMatchObject({ enforced: true, valid: false });
  });

  it("recognises verified statuses in string and tagged forms", () => {
    expect(isVerifiedStatus("verified")).toBe(true);
    expect(isVerifiedStatus({ tag: "Verified" })).toBe(true);
    expect(isVerifiedStatus("pending")).toBe(false);
    expect(isVerifiedStatus(undefined)).toBe(false);
  });

  it("serializes paid tools under the state mutex", () => {
    expect(serializesStateTool("mindvault_buy")).toBe(true);
    expect(serializesStateTool("mindvault_buy_lease")).toBe(true);
  });
});
