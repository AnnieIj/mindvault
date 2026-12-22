/**
 * SQLite storage adapter for purchase receipts (#425).
 *
 * The JSON file under ~/.mindvault stays the default. Setting
 * MINDVAULT_STORAGE=sqlite switches receipt reads and writes to a WAL-mode
 * SQLite database beside it, so queries by resource, network and profile use
 * indexes instead of rereading and rewriting the whole file.
 *
 * Uses Node's built-in `node:sqlite` (Node 22.13+), loaded lazily so the
 * package still starts on Node 20 with the JSON store. There is no native
 * dependency to build.
 *
 * Migration is idempotent. Each imported receipt gets a fingerprint derived
 * from its content plus its occurrence index, under a UNIQUE constraint, so
 * importing the same JSON twice adds nothing, and two genuinely identical
 * receipts are both kept.
 */

import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { PurchaseReceipt } from "./purchaseHistory.js";

const requireCjs = createRequire(import.meta.url);

type SqliteModule = { DatabaseSync: new (path: string) => DatabaseSync };

export interface SqliteAvailability {
  available: boolean;
  /** Why `node:sqlite` could not be loaded, when it could not. */
  reason?: string;
}

/** Whether this Node runtime ships the built-in `node:sqlite` module. */
export function sqliteAvailability(): SqliteAvailability {
  try {
    requireCjs("node:sqlite");
    return { available: true };
  } catch (err) {
    return { available: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Exact-match filters the database answers. Text search is applied by the caller. */
export interface SqliteReceiptQuery {
  resourceId?: string;
  network?: string;
  profile?: string;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS purchases (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    fingerprint TEXT NOT NULL UNIQUE,
    resource_id TEXT NOT NULL,
    network     TEXT NOT NULL,
    profile     TEXT NOT NULL,
    timestamp   TEXT NOT NULL,
    receipt_ref TEXT,
    payload     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS purchases_resource_time ON purchases (network, resource_id, timestamp);
  CREATE INDEX IF NOT EXISTS purchases_profile_time  ON purchases (profile, timestamp);
  CREATE INDEX IF NOT EXISTS purchases_time          ON purchases (timestamp);
  CREATE INDEX IF NOT EXISTS purchases_receipt_ref   ON purchases (receipt_ref);
`;

function canonical(receipt: PurchaseReceipt, profile: string): string {
  return JSON.stringify({ ...receipt, profile });
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export class PurchaseSqliteStore {
  private readonly insertStmt;
  private readonly queryStmtCache = new Map<string, ReturnType<DatabaseSync["prepare"]>>();

  private constructor(
    private readonly db: DatabaseSync,
    readonly path: string,
  ) {
    this.insertStmt = db.prepare(
      `INSERT OR IGNORE INTO purchases
         (fingerprint, resource_id, network, profile, timestamp, receipt_ref, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
  }

  /**
   * Open (creating if needed) the database in WAL mode. When the stored state
   * epoch differs from `epoch`, existing receipts belong to another state file
   * and are dropped, matching the JSON store's behaviour (#846).
   */
  static open(path: string, epoch: string): PurchaseSqliteStore {
    const { DatabaseSync: Database } = requireCjs("node:sqlite") as SqliteModule;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const db = new Database(path);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");
    db.exec(SCHEMA);
    const store = new PurchaseSqliteStore(db, path);
    store.ensureEpoch(epoch);
    return store;
  }

  close(): void {
    this.db.close();
  }

  private ensureEpoch(epoch: string): void {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'epoch'").get() as
      { value: string } | undefined;
    if (row?.value === epoch) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (row !== undefined) this.db.exec("DELETE FROM purchases");
      this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('epoch', ?)").run(epoch);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Append one receipt. Fingerprint is random, so every live append is kept. */
  append(receipt: PurchaseReceipt, profile: string): void {
    this.insertStmt.run(
      randomUUID(),
      receipt.resourceId,
      receipt.network,
      profile,
      receipt.timestamp,
      receipt.receiptRef,
      JSON.stringify(receipt),
    );
  }

  /**
   * Import receipts in one transaction. Returns how many were newly added.
   * Re-importing the same list adds nothing.
   */
  importReceipts(entries: Array<{ receipt: PurchaseReceipt; profile: string }>): number {
    const seen = new Map<string, number>();
    let added = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const { receipt, profile } of entries) {
        const content = canonical(receipt, profile);
        const occurrence = seen.get(content) ?? 0;
        seen.set(content, occurrence + 1);
        const fingerprint = sha256(`${occurrence}\u0000${content}`);
        const result = this.insertStmt.run(
          fingerprint,
          receipt.resourceId,
          receipt.network,
          profile,
          receipt.timestamp,
          receipt.receiptRef,
          JSON.stringify(receipt),
        );
        added += Number(result.changes);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return added;
  }

  /** Receipts matching the exact filters, newest first. Ties keep insertion order. */
  query(filter: SqliteReceiptQuery): PurchaseReceipt[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.resourceId) {
      clauses.push("resource_id = ?");
      params.push(filter.resourceId);
    }
    if (filter.network) {
      clauses.push("network = ?");
      params.push(filter.network);
    }
    if (filter.profile) {
      clauses.push("profile = ?");
      params.push(filter.profile);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const sql = `SELECT payload FROM purchases ${where} ORDER BY timestamp DESC, id ASC`;
    let stmt = this.queryStmtCache.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.queryStmtCache.set(sql, stmt);
    }
    const rows = stmt.all(...params) as Array<{ payload: string }>;
    return rows.map((row) => JSON.parse(row.payload) as PurchaseReceipt);
  }

  /** Distinct profiles present, sorted. */
  profiles(): string[] {
    const rows = this.db
      .prepare("SELECT DISTINCT profile FROM purchases ORDER BY profile")
      .all() as Array<{
      profile: string;
    }>;
    return rows.map((r) => r.profile);
  }

  count(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM purchases").get() as { n: number };
    return Number(row.n);
  }

  clear(): void {
    this.db.exec("DELETE FROM purchases");
  }
}
