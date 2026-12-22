/**
 * Registry methods the MCP tools call that the generated bindings do not
 * expose yet.
 *
 * `packages/registry-client/src/generated/index.ts` is produced from the
 * deployed contract by `pnpm contract:bindings`, which needs the stellar CLI
 * and a built wasm. It is missing `renew_lease`, `list_holder_leases_page`,
 * the refund methods, and the governance reads. The shapes below mirror the
 * Rust signatures in `contract/contracts/vault-registry/src/lib.rs`.
 *
 * Until the bindings are regenerated, {@link requireRegistryMethod} turns a
 * missing method into an explicit "regenerate the bindings" error instead of
 * a `TypeError` from inside a paid operation.
 */

import type { AssembledTransaction, MethodOptions, Result } from "@stellar/stellar-sdk/contract";
import type { Lease, LeaseTier } from "@mindvault/registry-client";

export interface LeasePageRaw {
  leases: Lease[];
  next_cursor: number | undefined;
}

export interface RefundReceiptRaw {
  refund_id: string;
  payment_receipt_id: string;
  resource_id: string;
  recipient: string;
  amount: bigint;
  tx_hash: string;
  initiated_by: string;
  recorded_at: number;
  admin_override: boolean;
  remaining_balance: bigint;
  reason_hash: string | undefined;
}

export interface RoleMembersPageRaw {
  members: string[];
  next_cursor: number | undefined;
}

export interface RegistryExtensions {
  renew_lease(
    args: {
      holder: string;
      resource_id: string;
      tier: LeaseTier;
      amount: bigint;
      tx_hash: string;
    },
    options?: MethodOptions,
  ): Promise<AssembledTransaction<Result<Lease>>>;
  list_holder_leases_page(
    args: { holder: string; cursor: number; limit: number },
    options?: MethodOptions,
  ): Promise<AssembledTransaction<LeasePageRaw>>;
  get_remaining_refundable(
    args: { payment_receipt_id: string },
    options?: MethodOptions,
  ): Promise<AssembledTransaction<Result<bigint>>>;
  get_refund_deadline(
    args: { payment_receipt_id: string },
    options?: MethodOptions,
  ): Promise<AssembledTransaction<Result<number>>>;
  get_refund(
    args: { refund_id: string },
    options?: MethodOptions,
  ): Promise<AssembledTransaction<Result<RefundReceiptRaw>>>;
  record_creator_refund(
    args: {
      creator: string;
      refund_id: string;
      payment_receipt_id: string;
      recipient: string;
      amount: bigint;
      tx_hash: string;
    },
    options?: MethodOptions,
  ): Promise<AssembledTransaction<Result<void>>>;
  record_admin_refund(
    args: {
      admin: string;
      refund_id: string;
      payment_receipt_id: string;
      recipient: string;
      amount: bigint;
      tx_hash: string;
    },
    options?: MethodOptions,
  ): Promise<AssembledTransaction<Result<void>>>;
  pending_admin_expiry(options?: MethodOptions): Promise<AssembledTransaction<number | undefined>>;
  recovery_admin(options?: MethodOptions): Promise<AssembledTransaction<string | undefined>>;
  list_role_members(
    args: { role: { tag: string; values?: undefined }; cursor: number; limit: number },
    options?: MethodOptions,
  ): Promise<AssembledTransaction<RoleMembersPageRaw>>;
  cancel_admin_nomination(options?: MethodOptions): Promise<AssembledTransaction<Result<void>>>;
  is_payments_paused(options?: MethodOptions): Promise<AssembledTransaction<boolean>>;
}

/**
 * Return `client` typed with the extension methods, after checking that the
 * generated bindings actually provide `method`. Throws a plain error that
 * names the fix when they do not.
 */
export function requireRegistryMethod<K extends keyof RegistryExtensions>(
  client: unknown,
  method: K,
): RegistryExtensions[K] {
  const fn = (client as Partial<RegistryExtensions>)[method];
  if (typeof fn !== "function") {
    throw new Error(
      `Registry bindings do not expose "${String(method)}". Regenerate them with ` +
        "`pnpm contract:bindings` against the current vault-registry contract, then rebuild the MCP server.",
    );
  }
  return fn.bind(client) as RegistryExtensions[K];
}

/**
 * Refuse to continue unless `wallet` is the registry's current on-chain admin.
 * Checked before signing, so an admin-only write never reaches the network
 * from a non-admin key.
 */
export async function assertWalletIsOnChainAdmin(
  client: { admin(): Promise<{ result: string | undefined }> },
  wallet: string,
): Promise<void> {
  const tx = await client.admin();
  if (tx.result !== wallet) {
    throw new Error(
      `The active wallet (${wallet}) is not the registry admin, so this operation is refused. ` +
        "Switch to the admin profile (mindvault_use_profile) and retry.",
    );
  }
}
