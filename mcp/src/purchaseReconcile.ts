/**
 * Batch purchase reconciliation — issue #431.
 *
 * A purchase can be seen by three independent sources:
 *
 *   1. the local receipt store (`purchaseHistory.ts`),
 *   2. the server's buyer payment history (`GET /buyers/:address/payments`),
 *   3. the on-chain purchase receipt anchor (`get_purchase_receipt`).
 *
 * If an MCP client crashes right after submitting an x402 payment these can
 * drift apart. `mindvault_reconcile_purchases` compares them for the active
 * wallet and reports every discrepancy in one call. With `repairLocal: true`
 * it also backfills receipts the server confirmed but the local store lacks.
 *
 * Classification is per server-confirmed payment, in priority order (first
 * match wins, so each payment is counted exactly once):
 *
 *   - amountMismatch — a local receipt matches by receiptRef but the USDC
 *                      amounts differ
 *   - missingLocal   — the server has a payment with no local receipt
 *   - missingOnChain — the server and local store agree but no on-chain
 *                      anchor exists for (resourceId, buyer)
 *   - matched        — present locally, amounts agree, anchored on-chain
 *
 * Local receipts that match no server payment are reported separately as
 * `localOnly`; they are not an error on their own (the server may not have
 * recorded a payment that was never submitted).
 *
 * I/O is injected so the classification and the idempotent repair are unit
 * testable without a network or a state directory.
 */

import { compareUsdc } from "./usdcAmount.js";
import type { PurchaseReceipt } from "./purchaseHistory.js";

export const PURCHASE_RECONCILE_SCHEMA = "mindvault.purchase-reconcile/v1" as const;

/** A confirmed payment as returned by `GET /buyers/:address/payments`. */
export interface ServerPayment {
  /** Server payment id; the local receipt's `receiptRef` refers to it. */
  id: string;
  resourceId: string;
  /** USDC decimal string. */
  amount: string;
  paidAt: string;
  network?: string;
}

/** Result of an on-chain anchor lookup for one (resourceId, buyer) pair. */
export type OnChainAnchorState = "anchored" | "missing" | "error";

export interface ReconcileInputs {
  buyer: string;
  localReceipts: PurchaseReceipt[];
  serverPayments: ServerPayment[];
  lookupAnchor: (resourceId: string, buyer: string) => Promise<OnChainAnchorState>;
  /**
   * Run `fn` with the state write lock held. Injected so the caller decides how
   * locking works; the default runs `fn` directly.
   */
  withStateLock?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Backfill missing local receipts. Default false — reconciliation is read-only. */
  repairLocal?: boolean;
  /** Persist one receipt into the local store. Required when repairLocal is true. */
  recordLocal?: (receipt: Omit<PurchaseReceipt, "timestamp"> & { timestamp: string }) => void;
  /** Local store read after the lock is taken, for the idempotency re-check. */
  readLocalReceipts?: () => PurchaseReceipt[];
  /** Clock override for repaired receipt timestamps. */
  now?: () => string;
}

export interface ReconcileItem {
  resourceId: string;
  amount: string;
  paidAt: string;
  serverPaymentId: string;
  localAmount?: string;
  onChain?: OnChainAnchorState;
  /** Whether this run wrote a local receipt for the item (repairLocal only). */
  repaired?: boolean;
}

export interface ReconcileCounts {
  matched: number;
  missingLocal: number;
  missingOnChain: number;
  amountMismatch: number;
  onChainErrors: number;
  localOnly: number;
  repaired: number;
}

export interface ReconcileReport {
  schema: typeof PURCHASE_RECONCILE_SCHEMA;
  buyer: string;
  repairLocal: boolean;
  counts: ReconcileCounts;
  matched: ReconcileItem[];
  missingLocal: ReconcileItem[];
  missingOnChain: ReconcileItem[];
  amountMismatch: ReconcileItem[];
  localOnly: Array<{ resourceId: string; amount: string; timestamp: string; receiptRef: string | null }>;
  onChainErrors: ReconcileItem[];
  message: string;
  next: string;
}

/**
 * Stable key for a local receipt. Receipts from before server payment ids were
 * recorded carry no receiptRef and cannot be matched to the server.
 */
function receiptKey(receipt: PurchaseReceipt): string | null {
  return receipt.receiptRef ? String(receipt.receiptRef) : null;
}

function toItem(payment: ServerPayment): ReconcileItem {
  return {
    resourceId: payment.resourceId,
    amount: payment.amount,
    paidAt: payment.paidAt,
    serverPaymentId: payment.id,
  };
}

/**
 * Build the local receipt that backfills a server payment. Only fields the
 * server actually knows are filled in; the tx hash stays null rather than being
 * guessed.
 */
export function receiptFromServerPayment(
  payment: ServerPayment,
  profile: string,
  now: string,
): Omit<PurchaseReceipt, "timestamp"> & { timestamp: string } {
  return {
    resourceId: payment.resourceId,
    amount: payment.amount,
    network: payment.network ?? "unknown",
    txHash: null,
    timestamp: payment.paidAt || now,
    receiptRef: payment.id,
    profile,
  };
}

/**
 * Compare the three sources and classify every discrepancy. Pure apart from the
 * injected lookup, lock and persistence callbacks.
 */
export async function reconcilePurchases(
  inputs: ReconcileInputs,
  profile: string,
): Promise<ReconcileReport> {
  const {
    buyer,
    localReceipts,
    serverPayments,
    lookupAnchor,
    repairLocal = false,
    recordLocal,
    readLocalReceipts,
    now = () => new Date().toISOString(),
  } = inputs;
  const withLock = inputs.withStateLock ?? (async <T>(fn: () => Promise<T>) => fn());

  const localByRef = new Map<string, PurchaseReceipt>();
  for (const receipt of localReceipts) {
    const key = receiptKey(receipt);
    if (key !== null && !localByRef.has(key)) localByRef.set(key, receipt);
  }
  const seenServerRefs = new Set<string>();

  const matched: ReconcileItem[] = [];
  const missingLocal: ReconcileItem[] = [];
  const missingOnChain: ReconcileItem[] = [];
  const amountMismatch: ReconcileItem[] = [];
  const onChainErrors: ReconcileItem[] = [];

  for (const payment of serverPayments) {
    const ref = String(payment.id);
    seenServerRefs.add(ref);
    const item = toItem(payment);
    const local = localByRef.get(ref);

    if (local) {
      const cmp = compareUsdc(local.amount, payment.amount);
      if (cmp !== 0) {
        item.localAmount = local.amount;
        amountMismatch.push(item);
        continue;
      }
    }

    const onChain = await lookupAnchor(payment.resourceId, buyer);
    item.onChain = onChain;

    if (!local) {
      // Local gap takes priority; the on-chain state is recorded on the item
      // but the payment is not also counted as unanchored.
      missingLocal.push(item);
      if (onChain === "error") onChainErrors.push(item);
      continue;
    }
    if (onChain === "error") {
      onChainErrors.push(item);
    } else if (onChain === "missing") {
      missingOnChain.push(item);
    } else {
      matched.push(item);
    }
  }

  const localOnly = localReceipts
    .filter((receipt) => {
      const key = receiptKey(receipt);
      return key === null || !seenServerRefs.has(key);
    })
    .map((receipt) => ({
      resourceId: receipt.resourceId,
      amount: receipt.amount,
      timestamp: receipt.timestamp,
      receiptRef: receipt.receiptRef,
    }));

  let repaired = 0;
  if (repairLocal && missingLocal.length > 0) {
    if (!recordLocal || !readLocalReceipts) {
      throw new Error("repairLocal requires recordLocal and readLocalReceipts.");
    }
    const record = recordLocal;
    const readLocal = readLocalReceipts;
    const toRepair = missingLocal.map((item) => ({
      item,
      payment: serverPayments.find((p) => String(p.id) === item.serverPaymentId)!,
    }));
    await withLock(async () => {
      // Re-read under the lock: a concurrent buy or an earlier repair may have
      // written the receipt already. Matching on receiptRef keeps this idempotent.
      const present = new Set(
        readLocal()
          .map(receiptKey)
          .filter((k): k is string => k !== null),
      );
      for (const { item, payment } of toRepair) {
        if (present.has(String(payment.id))) continue;
        record(receiptFromServerPayment(payment, profile, now()));
        present.add(String(payment.id));
        item.repaired = true;
        repaired += 1;
      }
    });
  }

  const counts: ReconcileCounts = {
    matched: matched.length,
    missingLocal: missingLocal.length,
    missingOnChain: missingOnChain.length,
    amountMismatch: amountMismatch.length,
    onChainErrors: onChainErrors.length,
    localOnly: localOnly.length,
    repaired,
  };

  const gaps = counts.missingLocal + counts.missingOnChain + counts.amountMismatch;
  const message =
    gaps === 0 && counts.onChainErrors === 0
      ? `All ${counts.matched} server payment(s) are consistent with local receipts and on-chain anchors.`
      : `Found ${counts.missingLocal} missing local receipt(s), ${counts.missingOnChain} unanchored payment(s), ` +
        `${counts.amountMismatch} amount mismatch(es), and ${counts.onChainErrors} on-chain lookup error(s).`;
  const next =
    counts.missingLocal > 0 && !repairLocal
      ? "Re-run with repairLocal: true to backfill missing local receipts."
      : counts.missingOnChain > 0
        ? "Unanchored payments may still be settling; re-run later or contact the publisher if they persist."
        : counts.onChainErrors > 0
          ? "Some on-chain lookups failed; re-run to retry them."
          : "No action needed.";

  return {
    schema: PURCHASE_RECONCILE_SCHEMA,
    buyer,
    repairLocal,
    counts,
    matched,
    missingLocal,
    missingOnChain,
    amountMismatch,
    localOnly,
    onChainErrors,
    message,
    next,
  };
}

export const PURCHASE_RECONCILE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    schema: { type: "string" },
    buyer: { type: "string" },
    repairLocal: { type: "boolean" },
    counts: {
      type: "object",
      properties: {
        matched: { type: "integer" },
        missingLocal: { type: "integer" },
        missingOnChain: { type: "integer" },
        amountMismatch: { type: "integer" },
        onChainErrors: { type: "integer" },
        localOnly: { type: "integer" },
        repaired: { type: "integer" },
      },
      required: ["matched", "missingLocal", "missingOnChain", "amountMismatch", "onChainErrors", "localOnly", "repaired"],
    },
    matched: { type: "array" },
    missingLocal: { type: "array" },
    missingOnChain: { type: "array" },
    amountMismatch: { type: "array" },
    localOnly: { type: "array" },
    onChainErrors: { type: "array" },
    message: { type: "string" },
    next: { type: "string" },
  },
  required: ["schema", "buyer", "repairLocal", "counts", "message", "next"],
} as const;
