import { describe, expect, it } from "vitest";
import {
  createPassphraseSecretStore,
  isSealedSecret,
  openSecret,
  profilesForDisk,
  sealSecret,
  unlockProfiles,
  WalletUnlockError,
  WALLET_UNLOCK_FAILED,
  WalletPassphraseRequiredError,
} from "./secretStore.js";
import type { WalletProfile } from "./profiles.js";

const PASS = "correct horse battery";
const PUB = "GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVW";
const SECRET = "SAAAABBBBCCCCDDDDEEEEFFFFGGGGHHHHIIIIJJJJKKKKLLLLMMMMNNNN";

describe("sealSecret / openSecret", () => {
  it("round-trips a secret and stores only ciphertext, salt, IV and tag", () => {
    const sealed = sealSecret(SECRET, PASS, PUB);
    expect(isSealedSecret(sealed)).toBe(true);
    expect(JSON.stringify(sealed)).not.toContain(SECRET);
    expect(openSecret(sealed, PASS, PUB)).toBe(SECRET);
  });

  it("uses fresh salt and IV on every seal", () => {
    const a = sealSecret(SECRET, PASS, PUB);
    const b = sealSecret(SECRET, PASS, PUB);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
  });

  it("fails with WALLET_UNLOCK_FAILED on a wrong passphrase", () => {
    const sealed = sealSecret(SECRET, PASS, PUB);
    let caught: unknown;
    try {
      openSecret(sealed, "wrong passphrase", PUB);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WalletUnlockError);
    expect((caught as WalletUnlockError).code).toBe(WALLET_UNLOCK_FAILED);
  });

  it("detects a flipped GCM auth tag", () => {
    const sealed = sealSecret(SECRET, PASS, PUB);
    const tag = Buffer.from(sealed.tag, "base64");
    tag[0] ^= 0x01;
    expect(() => openSecret({ ...sealed, tag: tag.toString("base64") }, PASS, PUB)).toThrow(
      WalletUnlockError,
    );
  });

  it("rejects a ciphertext moved to a different public key (AAD mismatch)", () => {
    const sealed = sealSecret(SECRET, PASS, PUB);
    expect(() => openSecret(sealed, PASS, "GOTHERPUBLICKEY")).toThrow(WalletUnlockError);
  });
});

describe("profilesForDisk", () => {
  it("seals an unlocked plaintext wallet and drops the plaintext", () => {
    const profiles: Record<string, WalletProfile> = {
      default: { wallet: { publicKey: PUB, secretKey: SECRET }, apiKey: "k" },
    };
    const disk = profilesForDisk(profiles, createPassphraseSecretStore(PASS));
    expect(disk.default.wallet).toBeUndefined();
    expect(disk.default.sealedWallet?.publicKey).toBe(PUB);
    expect(JSON.stringify(disk)).not.toContain(SECRET);
    expect(disk.default.apiKey).toBe("k");
  });

  it("keeps existing ciphertext for a locked profile", () => {
    const sealedWallet = { publicKey: PUB, sealed: sealSecret(SECRET, PASS, PUB) };
    const disk = profilesForDisk({ default: { sealedWallet } }, null);
    expect(disk.default.sealedWallet).toEqual(sealedWallet);
  });

  it("keeps a legacy plaintext wallet when no passphrase is available", () => {
    const disk = profilesForDisk(
      { default: { wallet: { publicKey: PUB, secretKey: SECRET } } },
      null,
    );
    expect(disk.default.wallet).toEqual({ publicKey: PUB, secretKey: SECRET });
  });
});

describe("unlockProfiles", () => {
  it("opens sealed wallets with the right passphrase", () => {
    const disk = profilesForDisk(
      { default: { wallet: { publicKey: PUB, secretKey: SECRET } } },
      createPassphraseSecretStore(PASS),
    );
    const unlocked = unlockProfiles(disk, createPassphraseSecretStore(PASS));
    expect(unlocked.default.wallet).toEqual({ publicKey: PUB, secretKey: SECRET });
    expect(unlocked.default.sealedWallet).toBeUndefined();
  });

  it("is all-or-nothing: a wrong passphrase throws and leaves input untouched", () => {
    const disk = profilesForDisk(
      { default: { wallet: { publicKey: PUB, secretKey: SECRET } } },
      createPassphraseSecretStore(PASS),
    );
    const snapshot = JSON.stringify(disk);
    expect(() => unlockProfiles(disk, createPassphraseSecretStore("wrong passphrase"))).toThrow(
      WalletUnlockError,
    );
    expect(JSON.stringify(disk)).toBe(snapshot);
  });
});

describe("passphrase requirement", () => {
  it("refuses to build a store without a passphrase", () => {
    expect(() => createPassphraseSecretStore("")).toThrow(WalletPassphraseRequiredError);
  });
});
