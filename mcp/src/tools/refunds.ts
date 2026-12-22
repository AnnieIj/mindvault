/**
 * Refund workflow tools (#421): inspect a payment's refund state, and record
 * a creator or admin refund.
 *
 * The registry never moves USDC. A refund is therefore two steps: transfer
 * USDC to the recipient, then record the transfer hash on-chain. Both steps
 * are preceded by a preflight that rejects over-refunds and closed refund
 * windows before anything is signed.
 *
 * The contract's public refund entrypoints take no reason argument, so the
 * reason is hashed locally and echoed in the tool output only. It is not
 * stored on-chain.
 */

import { createHash } from "node:crypto";
import { createRegistryClient } from "@mindvault/registry-client";
import {
  _isMock,
  captureProfileSnapshot,
  NETWORK,
  networkPreset,
  REGISTRY_CONTRACT_ID,
  REGISTRY_NETWORK_PASSPHRASE,
  SOROBAN_RPC_URL,
} from "../runtime.js";
import { mapRegistryError, mapTransportError, mcpError } from "../errorMapping.js";
import { assertAutoPaymentWithinCeiling } from "../paymentCeiling.js";
import { recordResourceHistory } from "../resourceHistory.js";
import { explorerTxUrl } from "../stellarExplorer.js";
import { stroopsToUsdc, usdcToStroops } from "../usdcAmount.js";
import { transferUsdc, UsdcTransferError } from "../usdcTransfer.js";
import { logOnchainTransaction } from "../auditLog.js";
import {
  assertWalletIsOnChainAdmin,
  requireRegistryMethod,
  type RefundReceiptRaw,
} from "./registryExtensions.js";
import { latestLedgerSequence } from "./leases.js";

export const REFUND_MODES = ["creator", "admin"] as const;
export type RefundMode = (typeof REFUND_MODES)[number];

/** Deterministic, prefixed SHA-256 of a refund reason. */
export function refundReasonHash(reason: string): string {
  return `sha256:${createHash("sha256").update(reason, "utf8").digest("hex")}`;
}

/**
 * Refund id derived from the refund's inputs. Retrying the same refund yields
 * the same id, so the contract rejects a duplicate instead of recording it
 * twice. Pass an explicit refundId to record a second, identical refund.
 */
export function deriveRefundId(
  paymentReceiptId: string,
  amountStroops: bigint,
  recipient: string,
  reasonHash: string,
): string {
  const digest = createHash("sha256")
    .update([paymentReceiptId, amountStroops.toString(), recipient, reasonHash].join("|"), "utf8")
    .digest("hex");
  return `rf-${digest.slice(0, 40)}`;
}

function registryClient(publicKey?: string) {
  return createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    ...(publicKey ? { publicKey } : {}),
  });
}

function unwrapOrThrow<T>(
  res: { isErr(): boolean; unwrap(): T; unwrapErr(): { message: string } },
  operation: string,
): T {
  if (res.isErr()) {
    throw mcpError(mapRegistryError({ operation, message: res.unwrapErr().message }));
  }
  return res.unwrap();
}

/**
 * Read the refund state of a payment: the receipt, what can still be refunded,
 * and the exclusive ledger at which the creator's refund window closes.
 * A deadline that cannot be read (for example, a receipt that is not yet
 * settled) comes back as `deadlineError` rather than failing the whole read.
 */
async function readRefundState(paymentReceiptId: string) {
  const client = registryClient();
  const operation = `Refund lookup failed for receipt "${paymentReceiptId}"`;
  let payment;
  let remainingRefundable: bigint;
  try {
    const getRemaining = requireRegistryMethod(client, "get_remaining_refundable");
    const [paymentTx, remainingTx] = await Promise.all([
      client.get_payment({ receipt_id: paymentReceiptId }),
      getRemaining({ payment_receipt_id: paymentReceiptId }),
    ]);
    payment = unwrapOrThrow(paymentTx.result, operation);
    remainingRefundable = unwrapOrThrow(remainingTx.result, operation);
  } catch (err) {
    if (err instanceof Error && "code" in err) throw err;
    throw mcpError(mapTransportError({ operation, source: "soroban", error: err }));
  }

  let deadlineLedger: number | null = null;
  let deadlineError: string | null = null;
  try {
    const getDeadline = requireRegistryMethod(client, "get_refund_deadline");
    const deadlineTx = await getDeadline({ payment_receipt_id: paymentReceiptId });
    if (deadlineTx.result.isErr()) {
      deadlineError = deadlineTx.result.unwrapErr().message;
    } else {
      deadlineLedger = deadlineTx.result.unwrap();
    }
  } catch (err) {
    if (err instanceof Error && "code" in err) throw err;
    deadlineError = err instanceof Error ? err.message : String(err);
  }

  return {
    client,
    payment,
    remainingRefundable,
    deadlineLedger,
    deadlineError,
  };
}

/** The bindings encode unit enums as `{ tag }` objects; normalize to the tag. */
function paymentStateName(state: unknown): string {
  return typeof state === "string" ? state : ((state as { tag: string }).tag ?? String(state));
}

function refundWindowStatus(
  deadlineLedger: number | null,
  currentLedger: number | null,
): "open" | "closed" | "unknown" {
  if (deadlineLedger === null || currentLedger === null) return "unknown";
  return currentLedger < deadlineLedger ? "open" : "closed";
}

function refundView(refund: RefundReceiptRaw) {
  return {
    refundId: refund.refund_id,
    paymentReceiptId: refund.payment_receipt_id,
    resourceId: refund.resource_id,
    recipient: refund.recipient,
    amountUsdc: stroopsToUsdc(refund.amount),
    txHash: refund.tx_hash,
    initiatedBy: refund.initiated_by,
    recordedAtLedger: refund.recorded_at,
    adminOverride: refund.admin_override,
    remainingBalanceUsdc: stroopsToUsdc(refund.remaining_balance),
  };
}

export interface RefundInspectOptions {
  refundId?: string;
}

/**
 * Report a payment's refund position: remaining refundable balance, the
 * refund deadline and whether the window is open, and optionally one prior
 * refund by id. Read-only.
 */
export async function refundInspect(
  paymentReceiptId: string,
  options: RefundInspectOptions = {},
): Promise<string> {
  if (_isMock()) {
    return JSON.stringify(
      {
        status: "success",
        source: "mock",
        paymentReceiptId,
        remainingRefundableUsdc: "0.5000000",
        refundWindow: "open",
      },
      null,
      2,
    );
  }
  const state = await readRefundState(paymentReceiptId);
  const currentLedger = await latestLedgerSequence();
  const amountUsdc = stroopsToUsdc(state.payment.amount);
  const remaining = stroopsToUsdc(state.remainingRefundable);

  let refund: ReturnType<typeof refundView> | null = null;
  let refundLookupError: string | null = null;
  if (options.refundId) {
    try {
      const getRefund = requireRegistryMethod(state.client, "get_refund");
      const tx = await getRefund({ refund_id: options.refundId });
      if (tx.result.isErr()) {
        refundLookupError = tx.result.unwrapErr().message;
      } else {
        refund = refundView(tx.result.unwrap());
      }
    } catch (err) {
      refundLookupError = err instanceof Error ? err.message : String(err);
    }
  }

  return JSON.stringify(
    {
      status: "success",
      source: "on-chain",
      paymentReceiptId,
      resourceId: state.payment.resource_id,
      payer: state.payment.payer,
      paymentState: paymentStateName(state.payment.state),
      amountUsdc,
      refundedUsdc: stroopsToUsdc(state.payment.amount - state.remainingRefundable),
      remainingRefundableUsdc: remaining,
      refundDeadlineLedger: state.deadlineLedger,
      currentLedger,
      refundWindow: refundWindowStatus(state.deadlineLedger, currentLedger),
      deadlineError: state.deadlineError,
      refund,
      refundLookupError,
      contract: REGISTRY_CONTRACT_ID,
      network: REGISTRY_NETWORK_PASSPHRASE,
    },
    null,
    2,
  );
}

export interface RefundRecordInput {
  paymentReceiptId: string;
  amount: string;
  recipient: string;
  reason: string;
  mode: RefundMode;
  refundId?: string;
  dryRun?: boolean;
  maxAutoPayUsdc?: string;
  onProgress?: (progress: number, total?: number, message?: string) => Promise<void>;
}

/**
 * Refund part of a settled payment: preflight against the remaining balance
 * and refund window, transfer USDC to the recipient, then record the transfer
 * on-chain. Creator refunds must fall inside the window; admin refunds bypass
 * it, and the active wallet must be the registry admin.
 */
export async function refundRecord(input: RefundRecordInput): Promise<string> {
  if (!REFUND_MODES.includes(input.mode)) {
    throw new Error(`Unknown refund mode "${input.mode}". Use one of: ${REFUND_MODES.join(", ")}.`);
  }
  if (_isMock()) {
    return JSON.stringify(
      {
        status: input.dryRun ? "dry-run" : "success",
        source: "mock",
        operation: "refund-record",
        paymentReceiptId: input.paymentReceiptId,
        mode: input.mode,
        amountUsdc: input.amount,
      },
      null,
      2,
    );
  }

  const amountStroops = usdcToStroops(input.amount);
  if (amountStroops === null || amountStroops <= 0n) {
    throw new Error(`Refund amount "${input.amount}" is not a valid positive USDC amount.`);
  }
  const amountUsdc = stroopsToUsdc(amountStroops);

  const snapshot = captureProfileSnapshot();
  const wallet = snapshot.wallet;
  const reasonHash = refundReasonHash(input.reason);
  const refundId =
    input.refundId ??
    deriveRefundId(input.paymentReceiptId, amountStroops, input.recipient, reasonHash);

  await input.onProgress?.(1, 5, "Checking refund preflight");
  const state = await readRefundState(input.paymentReceiptId);
  const currentLedger = await latestLedgerSequence();

  // Preflight: reject before any signing.
  if (amountStroops > state.remainingRefundable) {
    throw new Error(
      `Refund of ${amountUsdc} USDC exceeds the remaining refundable balance of ${stroopsToUsdc(state.remainingRefundable)} USDC for receipt "${input.paymentReceiptId}".`,
    );
  }
  const windowStatus = refundWindowStatus(state.deadlineLedger, currentLedger);
  if (input.mode === "creator") {
    if (state.deadlineLedger === null) {
      throw new Error(
        `Cannot verify the refund window for receipt "${input.paymentReceiptId}": ${state.deadlineError ?? "unknown error"}.`,
      );
    }
    if (windowStatus !== "open") {
      throw new Error(
        `The creator refund window for receipt "${input.paymentReceiptId}" is closed (deadline ledger ${state.deadlineLedger}, current ledger ${currentLedger ?? "unknown"}). Ask a registry admin to record an admin refund.`,
      );
    }
  }

  assertAutoPaymentWithinCeiling({ price: amountUsdc, maxAutoPayUsdc: input.maxAutoPayUsdc });

  const registry = registryClient(wallet.publicKey);
  if (input.mode === "admin") {
    await assertWalletIsOnChainAdmin(registry, wallet.publicKey);
  }

  const preflight = {
    paymentReceiptId: input.paymentReceiptId,
    resourceId: state.payment.resource_id,
    payer: state.payment.payer,
    amountUsdc,
    amountStroops: amountStroops.toString(),
    remainingBeforeUsdc: stroopsToUsdc(state.remainingRefundable),
    remainingAfterUsdc: stroopsToUsdc(state.remainingRefundable - amountStroops),
    refundDeadlineLedger: state.deadlineLedger,
    currentLedger,
    refundWindow: windowStatus,
    mode: input.mode,
    refundId,
    reasonHash,
    recipient: input.recipient,
  };

  if (input.dryRun) {
    return JSON.stringify(
      {
        mode: "dry-run",
        operation: "refund-record",
        validation: { amount: { valid: true }, remainingBalance: { valid: true }, window: true },
        preflight,
        steps: [
          `Transfer ${amountUsdc} USDC from ${wallet.publicKey} to ${input.recipient}`,
          `Record ${input.mode} refund ${refundId} on the vault registry with the transfer hash`,
        ],
        note: "The reason hash is echoed in this output and is not stored on-chain.",
      },
      null,
      2,
    );
  }

  await input.onProgress?.(2, 5, "Sending USDC refund");
  let payment;
  try {
    payment = await transferUsdc({
      secretKey: wallet.secretKey,
      to: input.recipient,
      amountStroops,
      usdcSacContractId: networkPreset.usdcSacContractId,
      rpcUrl: SOROBAN_RPC_URL,
      networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    });
  } catch (err) {
    const detail = err instanceof UsdcTransferError && err.txHash ? ` (tx ${err.txHash})` : "";
    throw mcpError(
      mapTransportError({
        operation: `Refund payment failed for receipt "${input.paymentReceiptId}"${detail}`,
        source: "soroban",
        error: err,
      }),
    );
  }

  await input.onProgress?.(3, 5, "Recording refund on-chain");
  const started = Date.now();
  const operation = `Refund record failed for receipt "${input.paymentReceiptId}" after transfer ${payment.txHash}`;
  try {
    const tx =
      input.mode === "creator"
        ? await requireRegistryMethod(
            registry,
            "record_creator_refund",
          )({
            creator: wallet.publicKey,
            refund_id: refundId,
            payment_receipt_id: input.paymentReceiptId,
            recipient: input.recipient,
            amount: amountStroops,
            tx_hash: payment.txHash,
          })
        : await requireRegistryMethod(
            registry,
            "record_admin_refund",
          )({
            admin: wallet.publicKey,
            refund_id: refundId,
            payment_receipt_id: input.paymentReceiptId,
            recipient: input.recipient,
            amount: amountStroops,
            tx_hash: payment.txHash,
          });
    if (tx.result.isErr()) {
      throw mcpError(mapRegistryError({ operation, message: tx.result.unwrapErr().message }));
    }
    const { Keypair, Transaction } = await import("@stellar/stellar-sdk");
    const keypair = Keypair.fromSecret(wallet.secretKey);
    await tx.signAndSend({
      signTransaction: async (xdr: string) => {
        const stellarTx = new Transaction(xdr, REGISTRY_NETWORK_PASSPHRASE);
        stellarTx.sign(keypair);
        return { signedTxXdr: stellarTx.toXDR() };
      },
    });
    logOnchainTransaction(
      "refund-record",
      input.paymentReceiptId,
      payment.txHash,
      Date.now() - started,
      true,
    );
  } catch (err) {
    logOnchainTransaction(
      "refund-record",
      input.paymentReceiptId,
      payment.txHash,
      Date.now() - started,
      false,
    );
    if (err instanceof Error && "code" in err) throw err;
    throw mcpError(mapTransportError({ operation, source: "soroban", error: err }));
  }

  await input.onProgress?.(4, 5, "Recording history");
  try {
    recordResourceHistory({
      resourceId: state.payment.resource_id,
      kind: "refunded",
      actor: wallet.publicKey,
      recipient: input.recipient,
      amount: amountUsdc,
      txHash: payment.txHash,
      network: snapshot.network,
    });
  } catch {
    // Local history must never mask a completed on-chain refund.
  }

  await input.onProgress?.(5, 5, "Refund recorded");
  return JSON.stringify(
    {
      status: "success",
      operation: "refund-record",
      mode: input.mode,
      refundId,
      paymentReceiptId: input.paymentReceiptId,
      resourceId: state.payment.resource_id,
      recipient: input.recipient,
      amountUsdc,
      refundTxHash: payment.txHash,
      refundExplorerUrl: explorerTxUrl(payment.txHash),
      reasonHash,
      reasonStoredOnChain: false,
      remainingAfterUsdc: stroopsToUsdc(state.remainingRefundable - amountStroops),
      network: NETWORK,
    },
    null,
    2,
  );
}
