/**
 * Integrity check for content delivered by `mindvault_buy` (#429).
 *
 * After x402 payment, the API returns the purchased content. Without a check,
 * a server that tampers with that payload would be believed. This module
 * hashes the delivered bytes with SHA-256 and compares the digest with the
 * on-chain anchor for the resource (the attestation hash in `vault-registry`).
 *
 * Outcomes:
 *   - "verified"   the digest matches the on-chain anchor.
 *   - "mismatch"   the digest differs from the anchor. The caller must warn and
 *                  audit-log it. The payment and receipt are not reverted.
 *   - "unanchored" the resource has no on-chain anchor, so nothing can be
 *                  checked. This is reported, not treated as a pass.
 *   - "disabled"   the caller opted out with verifyIntegrity: false.
 *
 * Pure functions only, so the comparison is easy to unit-test.
 */

import { createHash } from "node:crypto";
import { canonicalizeMetadataHash } from "./metadataHash.js";

export type IntegrityStatus = "verified" | "mismatch" | "unanchored" | "disabled";

export interface IntegrityCheck {
  /** True only when the delivered bytes match the on-chain anchor. */
  verified: boolean;
  status: IntegrityStatus;
  /** Canonical `sha256:<hex>` anchor from chain, or null when unanchored or disabled. */
  expectedHash: string | null;
  /** Canonical `sha256:<hex>` digest of the delivered bytes. */
  actualHash: string | null;
  /** Where the expected hash came from. */
  source: "on-chain-attestation" | "none";
  /** Human-readable explanation for the summary. */
  message: string;
}

/** SHA-256 of the delivered bytes as canonical `sha256:<lowercase hex>`. */
export function contentSha256(body: string | Buffer): string {
  return `sha256:${createHash("sha256").update(body).digest("hex")}`;
}

/**
 * Compare the delivered digest with the on-chain anchor.
 *
 * `expectedRaw` is the value returned by the registry, which may be bare hex
 * or algorithm-prefixed. It is canonicalized before comparison. An anchor that
 * cannot be parsed is treated as unanchored rather than as a mismatch, since a
 * malformed anchor says nothing about the bytes.
 */
export function buildIntegrityCheck(input: {
  delivered: string | Buffer;
  expectedRaw: string | null | undefined;
  verifyIntegrity: boolean;
}): IntegrityCheck {
  if (!input.verifyIntegrity) {
    return {
      verified: false,
      status: "disabled",
      expectedHash: null,
      actualHash: null,
      source: "none",
      message: "Integrity check disabled by verifyIntegrity: false.",
    };
  }

  const actualHash = contentSha256(input.delivered);
  const expectedHash = input.expectedRaw ? canonicalizeMetadataHash(input.expectedRaw) : null;

  if (!expectedHash) {
    return {
      verified: false,
      status: "unanchored",
      expectedHash: null,
      actualHash,
      source: "none",
      message:
        "No usable on-chain hash anchors this resource, so the delivered content could not be verified.",
    };
  }

  if (expectedHash === actualHash) {
    return {
      verified: true,
      status: "verified",
      expectedHash,
      actualHash,
      source: "on-chain-attestation",
      message: "Delivered content matches the on-chain hash.",
    };
  }

  return {
    verified: false,
    status: "mismatch",
    expectedHash,
    actualHash,
    source: "on-chain-attestation",
    message:
      "Delivered content does NOT match the on-chain hash. The server may have altered the content. The payment receipt is still recorded.",
  };
}
