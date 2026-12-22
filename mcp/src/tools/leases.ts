/**
 * Time-limited access leases (`mindvault_buy_lease`, `mindvault_lease_status`).
 *
 * A lease is an on-chain entitlement recorded in the `vault-registry`
 * contract: "holder may access resource until expiry_ledger". Buying one from
 * the agent side is two steps, because the registry never custodies funds:
 *
 *   1. pay the creator in USDC (a SAC `transfer`, see ../usdcTransfer.ts);
 *   2. call `buy_lease` with the payment hash, which records the lease as
 *      `Pending` until a settler confirms the transfer with `settle_lease`.
 *
 * `mindvault_lease_status` reads `get_lease` / `lease_is_active` so an agent
 * can check its window before re-buying. Both tools honour mock mode.
 */

import {
  createRegistryClient,
  Errors as RegistryErrors,
  LeaseTier,
  type Lease,
} from "@mindvault/registry-client";
import {
  _isMock,
  NETWORK,
  networkPreset,
  REGISTRY_CONTRACT_ID,
  REGISTRY_NETWORK_PASSPHRASE,
  SOROBAN_RPC_URL,
  requireWallet,
  captureProfileSnapshot,
} from "../runtime.js";
import { mapRegistryError, mapTransportError, mcpError } from "../errorMapping.js";
import { assertAutoPaymentWithinCeiling } from "../paymentCeiling.js";
import { recordPurchase } from "../purchaseHistory.js";
import { assertSpendPolicy, isVerifiedStatus } from "../spendPolicy.js";
import { recordResourceHistory } from "../resourceHistory.js";
import { explorerTxUrl } from "../stellarExplorer.js";
import { stroopsToUsdc } from "../usdcAmount.js";
import { transferUsdc, UsdcTransferError } from "../usdcTransfer.js";
import { mockBuyLease, mockLeaseStatus } from "../mock.js";
import { logOnchainTransaction } from "../auditLog.js";
import { requireRegistryMethod } from "./registryExtensions.js";

export const LEASE_TIER_NAMES = ["hour", "day", "week"] as const;
export type LeaseTierName = (typeof LEASE_TIER_NAMES)[number];

/** Map the tool's lowercase tier name to the contract enum. */
export function leaseTierFromName(name: string): LeaseTier {
  switch (name.toLowerCase()) {
    case "hour":
      return LeaseTier.Hour;
    case "day":
      return LeaseTier.Day;
    case "week":
      return LeaseTier.Week;
    default:
      throw new Error(`Unknown lease tier "${name}". Use one of: ${LEASE_TIER_NAMES.join(", ")}.`);
  }
}

export function leaseTierName(tier: LeaseTier): LeaseTierName {
  return tier === LeaseTier.Week ? "week" : tier === LeaseTier.Day ? "day" : "hour";
}

/** The bindings encode unit enums as `{ tag }` objects; normalize to the tag. */
function leaseStateName(state: Lease["state"]): string {
  return typeof state === "string" ? state : (state as { tag: string }).tag;
}

export interface LeaseView {
  resourceId: string;
  holder: string;
  tier: LeaseTierName;
  state: string;
  startLedger: number;
  expiryLedger: number;
  amountStroops: string;
  amountUsdc: string;
  txHash: string;
  recordedAt: number;
}

export function leaseView(lease: Lease): LeaseView {
  return {
    resourceId: lease.resource_id,
    holder: lease.holder,
    tier: leaseTierName(lease.tier),
    state: leaseStateName(lease.state),
    startLedger: lease.start_ledger,
    expiryLedger: lease.expiry_ledger,
    amountStroops: lease.amount.toString(),
    amountUsdc: stroopsToUsdc(lease.amount),
    txHash: lease.tx_hash,
    recordedAt: lease.recorded_at,
  };
}

function registryClient(publicKey?: string) {
  return createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    ...(publicKey ? { publicKey } : {}),
  });
}

function isNotFound(message: string): boolean {
  return message === RegistryErrors[2].message;
}

export interface BuyLeaseOptions {
  dryRun?: boolean;
  maxAutoPayUsdc?: string;
  onProgress?: (progress: number, total?: number, message?: string) => Promise<void>;
}

/**
 * Buy a lease on `resourceId` for `tierName`: quote the on-chain lease price,
 * enforce the auto-pay ceiling, pay the creator in USDC, then record the
 * lease with the payment hash. Returns a JSON summary.
 */
export async function buyLease(
  resourceId: string,
  tierName: string,
  options: BuyLeaseOptions = {},
): Promise<string> {
  const tier = leaseTierFromName(tierName);
  if (_isMock()) return mockBuyLease(resourceId, leaseTierName(tier), options.dryRun === true);

  const snapshot = captureProfileSnapshot();
  const wallet = snapshot.wallet;
  const client = registryClient(wallet.publicKey);

  await options.onProgress?.(1, 4, "Quoting lease price");
  let resource;
  let priceStroops: bigint;
  try {
    const [resourceTx, priceTx] = await Promise.all([
      client.get({ id: resourceId }),
      client.lease_price({ resource_id: resourceId, tier }),
    ]);
    if (resourceTx.result.isErr()) {
      const err = resourceTx.result.unwrapErr();
      throw mcpError(
        mapRegistryError({
          operation: `Lease quote failed for resource "${resourceId}"`,
          message: err.message,
          notFound: isNotFound(err.message),
        }),
      );
    }
    if (priceTx.result.isErr()) {
      throw mcpError(
        mapRegistryError({
          operation: `Lease quote failed for resource "${resourceId}"`,
          message: priceTx.result.unwrapErr().message,
        }),
      );
    }
    resource = resourceTx.result.unwrap();
    priceStroops = priceTx.result.unwrap();
  } catch (err) {
    if (err instanceof Error && "code" in err) throw err;
    throw mcpError(
      mapTransportError({
        operation: `Lease quote failed for resource "${resourceId}"`,
        source: "soroban",
        error: err,
      }),
    );
  }

  const priceUsdc = stroopsToUsdc(priceStroops);
  const intent = {
    resourceId,
    tier: leaseTierName(tier),
    creator: resource.creator,
    priceStroops: priceStroops.toString(),
    priceUsdc,
    network: NETWORK,
    contract: REGISTRY_CONTRACT_ID,
    usdcContract: networkPreset.usdcSacContractId,
  };
  assertAutoPaymentWithinCeiling({ price: priceUsdc, maxAutoPayUsdc: options.maxAutoPayUsdc });
  assertSpendPolicy(
    {
      resourceId,
      priceUsdc,
      creator: resource.creator,
      verified: isVerifiedStatus(resource.verified),
    },
    { profile: snapshot.profileName },
  );

  if (options.dryRun) {
    return JSON.stringify(
      {
        mode: "dry-run",
        operation: "buy-lease",
        validation: { resourceId: { valid: true }, tier: { valid: true } },
        intentions: intent,
        steps: [
          `Transfer ${priceUsdc} USDC from ${wallet.publicKey} to ${resource.creator}`,
          `Call buy_lease(${resourceId}, ${leaseTierName(tier)}) with the payment hash`,
          "Wait for a settler to confirm the payment (lease_status shows Active)",
        ],
      },
      null,
      2,
    );
  }

  await options.onProgress?.(2, 4, "Paying creator in USDC");
  let payment;
  try {
    payment = await transferUsdc({
      secretKey: wallet.secretKey,
      to: resource.creator,
      amountStroops: priceStroops,
      usdcSacContractId: networkPreset.usdcSacContractId,
      rpcUrl: SOROBAN_RPC_URL,
      networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    });
  } catch (err) {
    const detail = err instanceof UsdcTransferError && err.txHash ? ` (tx ${err.txHash})` : "";
    throw mcpError(
      mapTransportError({
        operation: `Lease payment failed for resource "${resourceId}"${detail}`,
        source: "soroban",
        error: err,
      }),
    );
  }

  await options.onProgress?.(3, 4, "Recording lease on-chain");
  let lease: Lease;
  try {
    const tx = await client.buy_lease({
      holder: wallet.publicKey,
      resource_id: resourceId,
      tier,
      amount: priceStroops,
      tx_hash: payment.txHash,
    });
    if (tx.result.isErr()) {
      throw mcpError(
        mapRegistryError({
          operation: `Lease record failed for resource "${resourceId}" after payment ${payment.txHash}`,
          message: tx.result.unwrapErr().message,
        }),
      );
    }
    const { Keypair, Transaction } = await import("@stellar/stellar-sdk");
    const keypair = Keypair.fromSecret(wallet.secretKey);
    const sent = await tx.signAndSend({
      signTransaction: async (xdr: string) => {
        const stellarTx = new Transaction(xdr, REGISTRY_NETWORK_PASSPHRASE);
        stellarTx.sign(keypair);
        return { signedTxXdr: stellarTx.toXDR() };
      },
    });
    lease = sent.result.isOk() ? sent.result.unwrap() : tx.result.unwrap();
  } catch (err) {
    if (err instanceof Error && "code" in err) throw err;
    throw mcpError(
      mapTransportError({
        operation: `Lease record failed for resource "${resourceId}" after payment ${payment.txHash}`,
        source: "soroban",
        error: err,
      }),
    );
  }

  await options.onProgress?.(4, 4, "Recording receipt");
  try {
    recordPurchase({
      resourceId,
      amount: priceUsdc,
      network: snapshot.network,
      profile: snapshot.profileName,
      txHash: payment.txHash,
      receiptRef: `lease:${leaseTierName(tier)}`,
      ...(resource.metadata ? { title: undefined } : {}),
    });
    recordResourceHistory({
      resourceId,
      kind: "purchased",
      actor: wallet.publicKey,
      recipient: resource.creator,
      amount: priceUsdc,
      txHash: payment.txHash,
      network: snapshot.network,
    });
  } catch {
    // Local receipt persistence must never mask a completed purchase.
  }

  return JSON.stringify(
    {
      status: "success",
      ...intent,
      paymentTxHash: payment.txHash,
      paymentExplorerUrl: explorerTxUrl(payment.txHash),
      lease: leaseView(lease),
      next: "The lease is Pending until a settler confirms the payment; poll mindvault_lease_status until it reports active.",
    },
    null,
    2,
  );
}

/**
 * Report the lease recorded for `(resourceId, holder)`, defaulting the
 * holder to the agent wallet, and whether it currently grants access.
 */
export async function leaseStatus(resourceId: string, holder?: string): Promise<string> {
  if (_isMock()) return mockLeaseStatus(resourceId, holder ?? "GMOCKHOLDER");
  const who = holder ?? requireWallet().publicKey;
  const client = registryClient();

  let leaseResult;
  let active: boolean;
  try {
    const [leaseTx, activeTx] = await Promise.all([
      client.get_lease({ resource_id: resourceId, holder: who }),
      client.lease_is_active({ resource_id: resourceId, holder: who }),
    ]);
    leaseResult = leaseTx.result;
    active = activeTx.result;
  } catch (err) {
    throw mcpError(
      mapTransportError({
        operation: `Lease lookup failed for resource "${resourceId}"`,
        source: "soroban",
        error: err,
      }),
    );
  }

  const base = {
    source: "on-chain",
    resourceId,
    holder: who,
    contract: REGISTRY_CONTRACT_ID,
    network: REGISTRY_NETWORK_PASSPHRASE,
  };
  if (leaseResult.isErr()) {
    const err = leaseResult.unwrapErr();
    if (isNotFound(err.message)) {
      return JSON.stringify(
        {
          ...base,
          found: false,
          active: false,
          message: `No lease recorded for ${who} on "${resourceId}".`,
        },
        null,
        2,
      );
    }
    throw mcpError(
      mapRegistryError({
        operation: `Lease lookup failed for resource "${resourceId}"`,
        message: err.message,
      }),
    );
  }
  const lease = leaseView(leaseResult.unwrap());
  return JSON.stringify(
    {
      ...base,
      found: true,
      active,
      lease,
      message: active
        ? `Lease active until ledger ${lease.expiryLedger}.`
        : `Lease found but not active (state ${lease.state}, expires at ledger ${lease.expiryLedger}).`,
    },
    null,
    2,
  );
}

// ── Lease quote, renew, and list (#420) ──────────────────────────────────────

/** Ledgers granted by each tier (see the mindvault_lease_quote description). */
export const LEASE_TIER_LEDGERS: Record<LeaseTierName, number> = {
  hour: 720,
  day: 17280,
  week: 120960,
};

/** Stellar closes a ledger about every five seconds; used only for time estimates. */
const APPROX_SECONDS_PER_LEDGER = 5;

export async function latestLedgerSequence(): Promise<number | null> {
  try {
    const { rpc } = await import("@stellar/stellar-sdk");
    const server = new rpc.Server(SOROBAN_RPC_URL, {
      allowHttp: SOROBAN_RPC_URL.startsWith("http://"),
    });
    const latest = await server.getLatestLedger();
    return latest.sequence;
  } catch {
    // An unreachable RPC must not hide lease data; the estimate is simply omitted.
    return null;
  }
}

/** Wall-clock estimate for a ledger number, or null when the current ledger is unknown. */
function estimateTimestamp(targetLedger: number, currentLedger: number | null): string | null {
  if (currentLedger === null) return null;
  const deltaSeconds = (targetLedger - currentLedger) * APPROX_SECONDS_PER_LEDGER;
  return new Date(Date.now() + deltaSeconds * 1000).toISOString();
}

/** Quote a resource's lease price for a tier and resolve its creator. Read-only. */
async function quoteOnChain(resourceId: string, tier: LeaseTier) {
  const client = registryClient();
  const operation = `Lease quote failed for resource "${resourceId}"`;
  try {
    const [resourceTx, priceTx] = await Promise.all([
      client.get({ id: resourceId }),
      client.lease_price({ resource_id: resourceId, tier }),
    ]);
    if (resourceTx.result.isErr()) {
      const err = resourceTx.result.unwrapErr();
      throw mcpError(
        mapRegistryError({ operation, message: err.message, notFound: isNotFound(err.message) }),
      );
    }
    if (priceTx.result.isErr()) {
      throw mcpError(mapRegistryError({ operation, message: priceTx.result.unwrapErr().message }));
    }
    return { resource: resourceTx.result.unwrap(), priceStroops: priceTx.result.unwrap() };
  } catch (err) {
    if (err instanceof Error && "code" in err) throw err;
    throw mcpError(mapTransportError({ operation, source: "soroban", error: err }));
  }
}

/**
 * Quote the on-chain price of a lease tier for a resource. Read-only; no payment.
 */
export async function leaseQuote(resourceId: string, tierName: string): Promise<string> {
  const tier = leaseTierFromName(tierName);
  const name = leaseTierName(tier);
  if (_isMock()) {
    const priceStroops = 10_000_000n;
    return JSON.stringify(
      {
        status: "success",
        source: "mock",
        resourceId,
        tier: name,
        priceStroops: priceStroops.toString(),
        priceUsdc: stroopsToUsdc(priceStroops),
        durationLedgers: LEASE_TIER_LEDGERS[name],
        network: NETWORK,
        contract: REGISTRY_CONTRACT_ID,
      },
      null,
      2,
    );
  }
  const { resource, priceStroops } = await quoteOnChain(resourceId, tier);
  return JSON.stringify(
    {
      status: "success",
      source: "on-chain",
      resourceId,
      tier: name,
      creator: resource.creator,
      priceStroops: priceStroops.toString(),
      priceUsdc: stroopsToUsdc(priceStroops),
      durationLedgers: LEASE_TIER_LEDGERS[name],
      network: NETWORK,
      contract: REGISTRY_CONTRACT_ID,
      usdcContract: networkPreset.usdcSacContractId,
      next: "Buy with mindvault_lease_buy, or extend an active lease with mindvault_lease_renew.",
    },
    null,
    2,
  );
}

export interface LeaseRenewOptions {
  dryRun?: boolean;
  maxAutoPayUsdc?: string;
  onProgress?: (progress: number, total?: number, message?: string) => Promise<void>;
}

/**
 * Extend the holder's active lease on `resourceId` by paying for another
 * `tierName` window. Requires an active, unexpired lease; the contract rejects
 * renewals of lapsed or missing leases.
 */
export async function leaseRenew(
  resourceId: string,
  tierName: string,
  options: LeaseRenewOptions = {},
): Promise<string> {
  const tier = leaseTierFromName(tierName);
  const name = leaseTierName(tier);
  if (_isMock()) {
    return JSON.stringify(
      {
        status: options.dryRun ? "dry-run" : "success",
        source: "mock",
        operation: "renew-lease",
        resourceId,
        tier: name,
      },
      null,
      2,
    );
  }

  const snapshot = captureProfileSnapshot();
  const wallet = snapshot.wallet;
  const client = registryClient(wallet.publicKey);
  const holder = wallet.publicKey;

  await options.onProgress?.(1, 4, "Checking the active lease");
  const [leaseTx, activeTx] = await Promise.all([
    client.get_lease({ resource_id: resourceId, holder }),
    client.lease_is_active({ resource_id: resourceId, holder }),
  ]);
  if (leaseTx.result.isErr()) {
    const err = leaseTx.result.unwrapErr();
    throw new Error(
      isNotFound(err.message)
        ? `No lease recorded for ${holder} on "${resourceId}" to renew. Buy one with mindvault_lease_buy.`
        : `Lease lookup failed for resource "${resourceId}": ${err.message}`,
    );
  }
  if (!activeTx.result) {
    throw new Error(
      `The lease on "${resourceId}" is not active, so it cannot be renewed. Buy a new one with mindvault_lease_buy.`,
    );
  }

  const { priceStroops, resource } = await quoteOnChain(resourceId, tier);
  const priceUsdc = stroopsToUsdc(priceStroops);
  assertAutoPaymentWithinCeiling({ price: priceUsdc, maxAutoPayUsdc: options.maxAutoPayUsdc });

  if (options.dryRun) {
    return JSON.stringify(
      {
        mode: "dry-run",
        operation: "renew-lease",
        validation: { resourceId: { valid: true }, tier: { valid: true }, activeLease: true },
        intentions: {
          resourceId,
          tier: name,
          creator: resource.creator,
          priceStroops: priceStroops.toString(),
          priceUsdc,
          network: NETWORK,
          contract: REGISTRY_CONTRACT_ID,
        },
        steps: [
          `Transfer ${priceUsdc} USDC from ${holder} to ${resource.creator}`,
          `Call renew_lease(${resourceId}, ${name}) with the payment hash`,
        ],
      },
      null,
      2,
    );
  }

  await options.onProgress?.(2, 4, "Paying creator in USDC");
  let payment;
  try {
    payment = await transferUsdc({
      secretKey: wallet.secretKey,
      to: resource.creator,
      amountStroops: priceStroops,
      usdcSacContractId: networkPreset.usdcSacContractId,
      rpcUrl: SOROBAN_RPC_URL,
      networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    });
  } catch (err) {
    const detail = err instanceof UsdcTransferError && err.txHash ? ` (tx ${err.txHash})` : "";
    throw mcpError(
      mapTransportError({
        operation: `Lease renewal payment failed for resource "${resourceId}"${detail}`,
        source: "soroban",
        error: err,
      }),
    );
  }

  await options.onProgress?.(3, 4, "Recording renewal on-chain");
  const started = Date.now();
  const renewLease = requireRegistryMethod(client, "renew_lease");
  let lease: Lease;
  try {
    const tx = await renewLease({
      holder,
      resource_id: resourceId,
      tier,
      amount: priceStroops,
      tx_hash: payment.txHash,
    });
    if (tx.result.isErr()) {
      throw mcpError(
        mapRegistryError({
          operation: `Lease renewal failed for resource "${resourceId}" after payment ${payment.txHash}`,
          message: tx.result.unwrapErr().message,
        }),
      );
    }
    const { Keypair, Transaction } = await import("@stellar/stellar-sdk");
    const keypair = Keypair.fromSecret(wallet.secretKey);
    const sent = await tx.signAndSend({
      signTransaction: async (xdr: string) => {
        const stellarTx = new Transaction(xdr, REGISTRY_NETWORK_PASSPHRASE);
        stellarTx.sign(keypair);
        return { signedTxXdr: stellarTx.toXDR() };
      },
    });
    lease = sent.result.unwrap();
    logOnchainTransaction("renew-lease", resourceId, payment.txHash, Date.now() - started, true);
  } catch (err) {
    logOnchainTransaction("renew-lease", resourceId, payment.txHash, Date.now() - started, false);
    if (err instanceof Error && "code" in err) throw err;
    throw mcpError(
      mapTransportError({
        operation: `Lease renewal failed for resource "${resourceId}" after payment ${payment.txHash}`,
        source: "soroban",
        error: err,
      }),
    );
  }

  await options.onProgress?.(4, 4, "Recording receipt");
  try {
    recordPurchase({
      resourceId,
      amount: priceUsdc,
      network: snapshot.network,
      profile: snapshot.profileName,
      txHash: payment.txHash,
      receiptRef: `lease-renew:${name}`,
    });
    recordResourceHistory({
      resourceId,
      kind: "purchased",
      actor: holder,
      recipient: resource.creator,
      amount: priceUsdc,
      txHash: payment.txHash,
      network: snapshot.network,
    });
  } catch {
    // Local receipt persistence must never mask a completed renewal.
  }

  const currentLedger = await latestLedgerSequence();
  return JSON.stringify(
    {
      status: "success",
      operation: "renew-lease",
      resourceId,
      tier: name,
      holder,
      priceUsdc,
      paymentTxHash: payment.txHash,
      paymentExplorerUrl: explorerTxUrl(payment.txHash),
      lease: leaseView(lease),
      expiresAtEstimate: estimateTimestamp(lease.expiry_ledger, currentLedger),
    },
    null,
    2,
  );
}

/**
 * List the holder's active, unexpired leases, one bounded page at a time.
 * Defaults to the agent wallet. Each lease includes an estimated expiry time.
 */
export async function leaseList(
  holder: string | undefined,
  cursor = 0,
  limit = 20,
): Promise<string> {
  if (_isMock()) {
    return JSON.stringify(
      {
        status: "success",
        source: "mock",
        holder: holder ?? "GMOCKHOLDER",
        currentLedger: null,
        leases: [],
        nextCursor: null,
      },
      null,
      2,
    );
  }
  const who = holder ?? requireWallet().publicKey;
  const client = registryClient();
  const listHolderLeases = requireRegistryMethod(client, "list_holder_leases_page");
  let page;
  try {
    page = (await listHolderLeases({ holder: who, cursor, limit })).result;
  } catch (err) {
    throw mcpError(
      mapTransportError({
        operation: `Lease listing failed for ${who}`,
        source: "soroban",
        error: err,
      }),
    );
  }
  const currentLedger = await latestLedgerSequence();
  return JSON.stringify(
    {
      status: "success",
      source: "on-chain",
      holder: who,
      contract: REGISTRY_CONTRACT_ID,
      network: REGISTRY_NETWORK_PASSPHRASE,
      currentLedger,
      leases: page.leases.map((lease) => ({
        ...leaseView(lease),
        active: true,
        expiresAtEstimate: estimateTimestamp(lease.expiry_ledger, currentLedger),
      })),
      nextCursor: page.next_cursor ?? null,
    },
    null,
    2,
  );
}
