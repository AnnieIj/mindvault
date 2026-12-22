/**
 * Encrypted-at-rest storage for wallet secret keys (#418).
 *
 * Wallet secrets are sealed before they reach `~/.mindvault/state.json`. Each
 * sealed envelope holds the ciphertext, a random salt (scrypt), a random IV,
 * and the AES-256-GCM auth tag. The wallet's public key is bound in as AAD, so
 * a ciphertext copied onto a different wallet fails to open.
 *
 * This module is filesystem-free and deterministic apart from the random
 * salt and IV. The passphrase is supplied by the caller and never stored here.
 *
 * Backends: the passphrase-encrypted file backend (`createPassphraseSecretStore`)
 * is implemented. The `SecretStore` interface is the seam for an OS keychain
 * adapter; no keychain adapter is bundled.
 */

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import type { AgentWallet, SealedWallet, WalletProfile } from "./profiles.js";

export const WALLET_UNLOCK_FAILED = "WALLET_UNLOCK_FAILED";
export const WALLET_PASSPHRASE_REQUIRED = "WALLET_PASSPHRASE_REQUIRED";

/** Thrown when a passphrase does not open a sealed secret, or the envelope was altered. */
export class WalletUnlockError extends Error {
  readonly code = WALLET_UNLOCK_FAILED;
  constructor() {
    super(
      "WALLET_UNLOCK_FAILED: the wallet passphrase is incorrect or the sealed wallet was modified. No state was changed.",
    );
    this.name = "WalletUnlockError";
  }
}

/** Thrown when a secret must be sealed but no passphrase is available. */
export class WalletPassphraseRequiredError extends Error {
  readonly code = WALLET_PASSPHRASE_REQUIRED;
  constructor() {
    super(
      "WALLET_PASSPHRASE_REQUIRED: set MINDVAULT_WALLET_PASSPHRASE, or call mindvault_wallet_unlock, before creating or importing a wallet so its secret is stored encrypted.",
    );
    this.name = "WalletPassphraseRequiredError";
  }
}

/** scrypt cost parameters: N=2^15 (about 32 MiB), r=8, p=1. */
export const SCRYPT_PARAMS = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;
const KEY_LEN = 32;
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
export const SEALED_SECRET_VERSION = 1;

/** On-disk envelope for one wallet secret. All binary fields are base64. */
export interface SealedSecret {
  v: typeof SEALED_SECRET_VERSION;
  kdf: "scrypt";
  alg: "aes-256-gcm";
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

/** Pluggable secret backend. Implementations must bind `aad` into the seal. */
export interface SecretStore {
  readonly backend: string;
  seal(plaintext: string, aad: string): SealedSecret;
  open(sealed: SealedSecret, aad: string): string;
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, KEY_LEN, SCRYPT_PARAMS);
}

function decodedLength(value: string): number {
  return Buffer.from(value, "base64").length;
}

/** Structural check for an untrusted envelope read from disk. */
export function isSealedSecret(value: unknown): value is SealedSecret {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.v === SEALED_SECRET_VERSION &&
    v.kdf === "scrypt" &&
    v.alg === "aes-256-gcm" &&
    typeof v.salt === "string" &&
    typeof v.iv === "string" &&
    typeof v.tag === "string" &&
    typeof v.ciphertext === "string" &&
    decodedLength(v.salt) === SALT_LEN &&
    decodedLength(v.iv) === IV_LEN &&
    decodedLength(v.tag) === TAG_LEN &&
    decodedLength(v.ciphertext) > 0
  );
}

/** Structural check for a sealed wallet entry (`publicKey` plus envelope). */
export function isSealedWallet(value: unknown): value is SealedWallet {
  if (!value || typeof value !== "object") return false;
  const w = value as Record<string, unknown>;
  return typeof w.publicKey === "string" && w.publicKey.length > 0 && isSealedSecret(w.sealed);
}

/**
 * Seal `plaintext` under a key derived from `passphrase`. `aad` is
 * authenticated but not encrypted.
 */
export function sealSecret(plaintext: string, passphrase: string, aad: string): SealedSecret {
  if (!passphrase) throw new WalletPassphraseRequiredError();
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const key = deriveKey(passphrase, salt);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_LEN });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    v: SEALED_SECRET_VERSION,
    kdf: "scrypt",
    alg: "aes-256-gcm",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

/**
 * Open a sealed secret. Any failure (wrong passphrase, flipped tag, altered
 * ciphertext, mismatched AAD) raises {@link WalletUnlockError}.
 */
export function openSecret(sealed: SealedSecret, passphrase: string, aad: string): string {
  if (!passphrase || !isSealedSecret(sealed)) throw new WalletUnlockError();
  try {
    const key = deriveKey(passphrase, Buffer.from(sealed.salt, "base64"));
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"), {
      authTagLength: TAG_LEN,
    });
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertext, "base64")),
      decipher.final(),
    ]);
    return plaintext.toString("utf8");
  } catch {
    throw new WalletUnlockError();
  }
}

/** The passphrase-encrypted file backend. */
export function createPassphraseSecretStore(passphrase: string): SecretStore {
  if (!passphrase) throw new WalletPassphraseRequiredError();
  return {
    backend: "passphrase-aes-256-gcm",
    seal: (plaintext, aad) => sealSecret(plaintext, passphrase, aad),
    open: (sealed, aad) => openSecret(sealed, passphrase, aad),
  };
}

/** Seal an unlocked wallet's secret, bound to its public key. */
export function sealWallet(wallet: AgentWallet, store: SecretStore): SealedWallet {
  return {
    publicKey: wallet.publicKey,
    sealed: store.seal(wallet.secretKey, wallet.publicKey),
  };
}

/** Open a sealed wallet entry. Throws {@link WalletUnlockError} on failure. */
export function openWallet(sealedWallet: SealedWallet, store: SecretStore): AgentWallet {
  return {
    publicKey: sealedWallet.publicKey,
    secretKey: store.open(sealedWallet.sealed, sealedWallet.publicKey),
  };
}

/**
 * Profiles in the shape written to disk.
 *
 * - An unlocked wallet is sealed when a store is available. Plaintext never
 *   reaches disk in that case, which also migrates legacy plaintext entries.
 * - Without a store, an unlocked plaintext wallet is kept as-is so a legacy
 *   user does not lose the key before they set a passphrase.
 * - A locked wallet keeps its existing ciphertext untouched.
 */
export function profilesForDisk(
  profiles: Record<string, WalletProfile>,
  store: SecretStore | null,
): Record<string, WalletProfile> {
  const out: Record<string, WalletProfile> = {};
  for (const [name, profile] of Object.entries(profiles)) {
    const next: WalletProfile = {};
    if (profile.wallet) {
      if (store) next.sealedWallet = sealWallet(profile.wallet, store);
      else next.wallet = profile.wallet;
    } else if (profile.sealedWallet) {
      next.sealedWallet = profile.sealedWallet;
    }
    if (profile.apiKey !== undefined) next.apiKey = profile.apiKey;
    if (profile.network !== undefined) next.network = profile.network;
    out[name] = next;
  }
  return out;
}

/**
 * Open every sealed wallet and return unlocked profiles. All-or-nothing: if
 * any envelope fails to open, this throws and the input is unchanged.
 */
export function unlockProfiles(
  profiles: Record<string, WalletProfile>,
  store: SecretStore,
): Record<string, WalletProfile> {
  const opened: Record<string, WalletProfile> = {};
  for (const [name, profile] of Object.entries(profiles)) {
    if (profile.sealedWallet && !profile.wallet) {
      const { sealedWallet, ...rest } = profile;
      opened[name] = { ...rest, wallet: openWallet(sealedWallet, store) };
    } else {
      opened[name] = profile;
    }
  }
  return opened;
}
