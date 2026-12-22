import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  _setPurchasesFilePath,
  listPurchases,
  purchaseBackend,
  purchaseProfiles,
  recordPurchase,
  PURCHASE_HISTORY_VERSION,
  type PurchaseReceipt,
} from "./purchaseHistory.js";
import { PurchaseSqliteStore, sqliteAvailability } from "./purchaseStore.js";

const sqlite = sqliteAvailability().available;

function receipt(i: number, overrides: Partial<PurchaseReceipt> = {}): PurchaseReceipt {
  return {
    resourceId: `res-${i % 3}`,
    amount: "1.00",
    network: "stellar:testnet",
    txHash: null,
    timestamp: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    receiptRef: `ref-${i}`,
    ...overrides,
  };
}

function writeLegacy(file: string, purchases: PurchaseReceipt[]): void {
  writeFileSync(file, JSON.stringify({ version: PURCHASE_HISTORY_VERSION, epoch: "", purchases }));
}

describe("purchase backend selection", () => {
  it("defaults to the JSON backend", () => {
    expect(purchaseBackend({} as NodeJS.ProcessEnv)).toBe("json");
  });

  it("accepts sqlite and rejects unknown values", () => {
    expect(purchaseBackend({ MINDVAULT_STORAGE: "sqlite" } as NodeJS.ProcessEnv)).toBe("sqlite");
    expect(() => purchaseBackend({ MINDVAULT_STORAGE: "postgres" } as NodeJS.ProcessEnv)).toThrow(
      /MINDVAULT_STORAGE must be/,
    );
  });
});

describe.skipIf(!sqlite)("purchase receipts on the SQLite backend (#425)", () => {
  let dir: string;
  let jsonFile: string;
  let dbFile: string;
  const savedStorage = process.env.MINDVAULT_STORAGE;
  const savedDb = process.env.MINDVAULT_PURCHASES_DB;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mv-purchases-"));
    jsonFile = join(dir, "purchases.json");
    dbFile = join(dir, "purchases.db");
    process.env.MINDVAULT_STORAGE = "sqlite";
    process.env.MINDVAULT_PURCHASES_DB = dbFile;
    _setPurchasesFilePath(jsonFile);
  });

  afterEach(() => {
    _setPurchasesFilePath(null);
    if (savedStorage === undefined) delete process.env.MINDVAULT_STORAGE;
    else process.env.MINDVAULT_STORAGE = savedStorage;
    if (savedDb === undefined) delete process.env.MINDVAULT_PURCHASES_DB;
    else process.env.MINDVAULT_PURCHASES_DB = savedDb;
    rmSync(dir, { recursive: true, force: true });
  });

  it("records and lists receipts newest first in the database file", () => {
    recordPurchase(receipt(1));
    recordPurchase(receipt(2));
    expect(listPurchases().map((r) => r.receiptRef)).toEqual(["ref-2", "ref-1"]);
    expect(existsSync(dbFile)).toBe(true);
    expect(existsSync(jsonFile)).toBe(false);
  });

  it("filters by resource and network", () => {
    recordPurchase(receipt(1, { resourceId: "a" }));
    recordPurchase(receipt(2, { resourceId: "b", network: "stellar:mainnet" }));
    expect(listPurchases({ resourceId: "a" })).toHaveLength(1);
    expect(listPurchases({ network: "stellar:mainnet" })[0].resourceId).toBe("b");
  });

  it("applies the free-text query case-insensitively against title", () => {
    recordPurchase(receipt(1, { title: "Solar Basics" }));
    recordPurchase(receipt(2, { title: "Other" }));
    expect(listPurchases({ query: "SOLAR" }).map((r) => r.title)).toEqual(["Solar Basics"]);
  });

  it("imports legacy JSON receipts and keeps a backup of the JSON file", () => {
    writeLegacy(jsonFile, [receipt(1), receipt(2, { profile: "buyer.alice" })]);
    expect(listPurchases()).toHaveLength(2);
    expect(existsSync(`${jsonFile}.pre-sqlite.bak`)).toBe(true);
  });

  it("is idempotent: importing the same receipts twice adds nothing", () => {
    const store = PurchaseSqliteStore.open(dbFile, "");
    try {
      const entries = [receipt(1), receipt(2)].map((r) => ({ receipt: r, profile: "(unscoped)" }));
      expect(store.importReceipts(entries)).toBe(2);
      expect(store.importReceipts(entries)).toBe(0);
      expect(store.count()).toBe(2);
    } finally {
      store.close();
    }
  });

  it("keeps two identical legacy receipts rather than collapsing them", () => {
    const store = PurchaseSqliteStore.open(dbFile, "");
    try {
      const same = { receipt: receipt(5), profile: "(unscoped)" };
      expect(store.importReceipts([same, same])).toBe(2);
      expect(store.count()).toBe(2);
    } finally {
      store.close();
    }
  });

  it("returns the same rows and order as the JSON backend", () => {
    writeLegacy(jsonFile, [
      receipt(1, { resourceId: "x" }),
      receipt(2, { resourceId: "y", profile: "p1" }),
      receipt(3, { resourceId: "x", profile: "p1" }),
    ]);
    const sqliteRows = listPurchases({ profile: "p1" }).map((r) => r.receiptRef);

    process.env.MINDVAULT_STORAGE = "json";
    const jsonRows = listPurchases({ profile: "p1" }).map((r) => r.receiptRef);
    process.env.MINDVAULT_STORAGE = "sqlite";

    expect(sqliteRows).toEqual(jsonRows);
    expect(sqliteRows).toEqual(["ref-3", "ref-2"]);
  });

  it("lists profiles, including unscoped legacy receipts", () => {
    recordPurchase(receipt(1, { profile: "buyer.bob" }));
    recordPurchase(receipt(2));
    expect(purchaseProfiles()).toEqual(["(unscoped)", "buyer.bob"]);
  });
});
