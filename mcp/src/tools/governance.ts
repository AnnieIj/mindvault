/**
 * Governance tools for registry operators (#422).
 *
 * `mindvault_governance_status` reads the whole governance picture in one
 * call: admins, pending nomination and its expiry, pause state, and every
 * role inventory. Two guarded writes follow: schedule or clear a payments
 * pause, and cancel a pending admin nomination.
 *
 * Both writes are admin-only on-chain. The MCP layer checks that the active
 * wallet is the registry admin before signing, so a mismatch is refused
 * without a network round trip. Mainnet confirmation is enforced by the
 * dispatcher's mainnet gate.
 */

import { createRegistryClient } from "@mindvault/registry-client";
import {
  _isMock,
  captureProfileSnapshot,
  NETWORK,
  REGISTRY_CONTRACT_ID,
  REGISTRY_NETWORK_PASSPHRASE,
  SOROBAN_RPC_URL,
} from "../runtime.js";
import { mapRegistryError, mapTransportError, mcpError } from "../errorMapping.js";
import { logOnchainTransaction } from "../auditLog.js";
import { latestLedgerSequence } from "./leases.js";
import {
  assertWalletIsOnChainAdmin,
  requireRegistryMethod,
  type RegistryExtensions,
} from "./registryExtensions.js";

export const ROLE_NAMES = ["Admin", "Verifier", "Moderator", "Settler"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

/** Members per role page (the contract caps pages at 20). */
const ROLE_PAGE_SIZE = 20;
/** Upper bound on pages per role, so one status call cannot run unbounded. */
const ROLE_MAX_PAGES = 10;

export const PAUSE_ACTIONS = ["pause_until", "pause_indefinitely", "unpause"] as const;
export type PauseAction = (typeof PAUSE_ACTIONS)[number];

const APPROX_SECONDS_PER_LEDGER = 5;

function registryClient(publicKey?: string) {
  return createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    ...(publicKey ? { publicKey } : {}),
  });
}

/** Parse an ISO 8601 timestamp or a Unix epoch in seconds into epoch seconds. */
export function parsePauseUntil(value: string, nowSeconds: number): number {
  const trimmed = value.trim();
  let seconds: number;
  if (/^\d+$/.test(trimmed)) {
    seconds = Number(trimmed);
  } else {
    const ms = Date.parse(trimmed);
    if (Number.isNaN(ms)) {
      throw new Error(
        `Cannot read "${value}" as a time. Use an ISO 8601 timestamp or Unix seconds.`,
      );
    }
    seconds = Math.floor(ms / 1000);
  }
  if (seconds <= nowSeconds) {
    throw new Error(
      `The pause end time must be in the future (got ${new Date(seconds * 1000).toISOString()}).`,
    );
  }
  return seconds;
}

async function listAllRoleMembers(
  listRole: RegistryExtensions["list_role_members"],
  role: RoleName,
): Promise<{ members: string[]; complete: boolean }> {
  const members: string[] = [];
  let cursor = 0;
  for (let page = 0; page < ROLE_MAX_PAGES; page++) {
    const tx = await listRole({
      role: { tag: role, values: undefined },
      cursor,
      limit: ROLE_PAGE_SIZE,
    });
    members.push(...tx.result.members);
    if (tx.result.next_cursor === undefined || tx.result.next_cursor === null) {
      return { members, complete: true };
    }
    cursor = tx.result.next_cursor;
  }
  return { members, complete: false };
}

function estimateTimestamp(targetLedger: number, currentLedger: number | null): string | null {
  if (currentLedger === null) return null;
  return new Date(
    Date.now() + (targetLedger - currentLedger) * APPROX_SECONDS_PER_LEDGER * 1000,
  ).toISOString();
}

/**
 * One-call governance snapshot: admins, pending nomination with expiry, pause
 * windows, and role inventories. Read-only.
 */
export async function governanceStatus(): Promise<string> {
  if (_isMock()) {
    return JSON.stringify(
      {
        status: "success",
        source: "mock",
        admin: "GMOCKADMIN",
        recoveryAdmin: null,
        pendingAdmin: null,
        pause: { paused: false, paymentsPaused: false, pauseUntil: null },
        roles: {},
      },
      null,
      2,
    );
  }
  const client = registryClient();
  const operation = "Governance status lookup failed";
  try {
    const listRole = requireRegistryMethod(client, "list_role_members");
    const recoveryAdmin = requireRegistryMethod(client, "recovery_admin");
    const paymentsPaused = requireRegistryMethod(client, "is_payments_paused");
    const [admin, recovery, pending, pendingExpiry, pauseUntil, paused, payments, currentLedger] =
      await Promise.all([
        client.admin(),
        recoveryAdmin(),
        client.pending_admin(),
        client.pending_admin_expiry(),
        client.pause_until(),
        client.is_paused(),
        paymentsPaused(),
        latestLedgerSequence(),
      ]);

    const roles: Record<string, { members: string[]; complete: boolean }> = {};
    for (const role of ROLE_NAMES) {
      roles[role.toLowerCase()] = await listAllRoleMembers(listRole, role);
    }

    const pauseUntilUnix = pauseUntil.result === undefined ? null : Number(pauseUntil.result);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const expiryLedger = pendingExpiry.result === undefined ? null : Number(pendingExpiry.result);

    return JSON.stringify(
      {
        status: "success",
        source: "on-chain",
        contract: REGISTRY_CONTRACT_ID,
        network: NETWORK,
        currentLedger,
        admin: admin.result ?? null,
        recoveryAdmin: recovery.result ?? null,
        pendingAdmin:
          pending.result === undefined
            ? null
            : {
                address: pending.result,
                expiryLedger,
                expiresInLedgers:
                  expiryLedger !== null && currentLedger !== null
                    ? expiryLedger - currentLedger
                    : null,
                expiresAtEstimate:
                  expiryLedger === null ? null : estimateTimestamp(expiryLedger, currentLedger),
              },
        pause: {
          paused: paused.result,
          paymentsPaused: payments.result,
          pauseUntil: pauseUntilUnix,
          pauseUntilIso:
            pauseUntilUnix === null ? null : new Date(pauseUntilUnix * 1000).toISOString(),
          indefinite: paused.result && pauseUntilUnix === null,
          remainingSeconds:
            pauseUntilUnix === null ? null : Math.max(0, pauseUntilUnix - nowSeconds),
        },
        roles,
        contractNote:
          "Role inventories are capped at the contract's per-role limit; complete=false means more pages exist.",
      },
      null,
      2,
    );
  } catch (err) {
    if (err instanceof Error && "code" in err) throw err;
    throw mcpError(mapTransportError({ operation, source: "soroban", error: err }));
  }
}

export interface PauseScheduleInput {
  action: PauseAction;
  until?: string;
  dryRun?: boolean;
}

/**
 * Schedule or clear a payments pause. `pause_until` pauses until the given
 * time; `pause_indefinitely` pauses until unpaused; `unpause` clears any pause.
 * Requires the active wallet to be the registry admin.
 */
export async function pauseSchedule(input: PauseScheduleInput): Promise<string> {
  if (!PAUSE_ACTIONS.includes(input.action)) {
    throw new Error(
      `Unknown pause action "${input.action}". Use one of: ${PAUSE_ACTIONS.join(", ")}.`,
    );
  }
  if (_isMock()) {
    return JSON.stringify(
      {
        status: input.dryRun ? "dry-run" : "success",
        source: "mock",
        operation: "pause-schedule",
        action: input.action,
      },
      null,
      2,
    );
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  let pauseUntilSeconds: number | null = null;
  if (input.action === "pause_until") {
    if (!input.until) throw new Error('action "pause_until" requires an until time.');
    pauseUntilSeconds = parsePauseUntil(input.until, nowSeconds);
  }

  const wallet = captureProfileSnapshot().wallet;
  const client = registryClient(wallet.publicKey);
  await assertWalletIsOnChainAdmin(client, wallet.publicKey);

  const preview = {
    action: input.action,
    adminWallet: wallet.publicKey,
    pauseUntilUnix: pauseUntilSeconds,
    pauseUntilIso:
      pauseUntilSeconds === null ? null : new Date(pauseUntilSeconds * 1000).toISOString(),
    contract: REGISTRY_CONTRACT_ID,
    network: NETWORK,
  };
  if (input.dryRun) {
    return JSON.stringify({ mode: "dry-run", operation: "pause-schedule", preview }, null, 2);
  }

  const started = Date.now();
  const operation = "Pause schedule update failed";
  try {
    const tx =
      input.action === "pause_until"
        ? await client.set_paused_until({
            admin: wallet.publicKey,
            pause_until: BigInt(pauseUntilSeconds as number),
          })
        : await client.set_paused({
            admin: wallet.publicKey,
            paused: input.action === "pause_indefinitely",
          });
    if (tx.result.isErr()) {
      throw mcpError(mapRegistryError({ operation, message: tx.result.unwrapErr().message }));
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
    sent.result.unwrap();
    logOnchainTransaction("pause-schedule", input.action, null, Date.now() - started, true);
  } catch (err) {
    logOnchainTransaction("pause-schedule", input.action, null, Date.now() - started, false);
    if (err instanceof Error && "code" in err) throw err;
    throw mcpError(mapTransportError({ operation, source: "soroban", error: err }));
  }

  return JSON.stringify({ status: "success", operation: "pause-schedule", ...preview }, null, 2);
}

export interface NominationCancelInput {
  dryRun?: boolean;
}

/**
 * Cancel the pending admin nomination. Requires a pending nomination and the
 * active wallet to be the current registry admin.
 */
export async function adminNominationCancel(input: NominationCancelInput = {}): Promise<string> {
  if (_isMock()) {
    return JSON.stringify(
      {
        status: input.dryRun ? "dry-run" : "success",
        source: "mock",
        operation: "admin-nomination-cancel",
      },
      null,
      2,
    );
  }
  const wallet = captureProfileSnapshot().wallet;
  const client = registryClient(wallet.publicKey);
  const pending = await client.pending_admin();
  if (pending.result === undefined) {
    throw new Error("There is no pending admin nomination to cancel.");
  }
  await assertWalletIsOnChainAdmin(client, wallet.publicKey);

  const preview = {
    adminWallet: wallet.publicKey,
    cancelledNominee: pending.result,
    contract: REGISTRY_CONTRACT_ID,
    network: NETWORK,
  };
  if (input.dryRun) {
    return JSON.stringify(
      { mode: "dry-run", operation: "admin-nomination-cancel", preview },
      null,
      2,
    );
  }

  const started = Date.now();
  const operation = "Admin nomination cancel failed";
  try {
    const cancel = requireRegistryMethod(client, "cancel_admin_nomination");
    const tx = await cancel();
    if (tx.result.isErr()) {
      throw mcpError(mapRegistryError({ operation, message: tx.result.unwrapErr().message }));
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
    sent.result.unwrap();
    logOnchainTransaction(
      "admin-nomination-cancel",
      pending.result,
      null,
      Date.now() - started,
      true,
    );
  } catch (err) {
    logOnchainTransaction(
      "admin-nomination-cancel",
      pending.result,
      null,
      Date.now() - started,
      false,
    );
    if (err instanceof Error && "code" in err) throw err;
    throw mcpError(mapTransportError({ operation, source: "soroban", error: err }));
  }

  return JSON.stringify(
    { status: "success", operation: "admin-nomination-cancel", ...preview },
    null,
    2,
  );
}
