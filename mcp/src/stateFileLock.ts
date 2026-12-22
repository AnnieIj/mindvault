/**
 * Cross-process lock for `~/.mindvault/state.json` (#427).
 *
 * `stateMutex.ts` and `mutex.ts` serialize tool calls inside one Node process.
 * Two MCP processes (for example two IDE windows) that share the same state
 * directory are not covered by them, so they can race on state writes.
 *
 * This lock is an on-disk lockfile created with `O_EXCL`, which is atomic on
 * local filesystems. The file records `{ pid, startedAt, hostname }` so a
 * waiter can tell who holds it and whether that holder is still alive:
 *
 * - Same host, dead PID → stale, reclaimed immediately.
 * - Any holder whose lockfile is older than `LOCK_STALE_MS` → stale, reclaimed.
 *   This covers holders on other hosts and holders that are alive but stuck.
 * - Otherwise the caller polls until `timeoutMs`, then fails with
 *   `STATE_LOCK_TIMEOUT` carrying the holder's diagnostics.
 */

import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "fs";
import { hostname as osHostname } from "os";
import { dirname } from "path";
import { randomBytes } from "crypto";

/** A lockfile older than this is treated as abandoned and reclaimed. */
export const LOCK_STALE_MS = 30_000;
/** Default bounded wait before giving up with `STATE_LOCK_TIMEOUT`. */
export const LOCK_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 25;

export interface LockHolder {
  pid: number;
  startedAt: string;
  hostname: string;
}

export class StateLockTimeoutError extends Error {
  readonly code = "STATE_LOCK_TIMEOUT";
  readonly holder: LockHolder | null;

  constructor(lockPath: string, holder: LockHolder | null, waitedMs: number) {
    const who = holder
      ? `pid ${holder.pid} on ${holder.hostname} since ${holder.startedAt}`
      : "an unknown holder (lockfile unreadable)";
    super(`STATE_LOCK_TIMEOUT: could not acquire ${lockPath} after ${waitedMs}ms; held by ${who}.`);
    this.holder = holder;
  }
}

/** Parse a lockfile body. Returns null for missing, partial, or malformed content. */
export function parseLockHolder(raw: string): LockHolder | null {
  try {
    const parsed = JSON.parse(raw) as Partial<LockHolder>;
    if (
      typeof parsed.pid === "number" &&
      typeof parsed.startedAt === "string" &&
      typeof parsed.hostname === "string"
    ) {
      return { pid: parsed.pid, startedAt: parsed.startedAt, hostname: parsed.hostname };
    }
    return null;
  } catch {
    return null;
  }
}

/** True when a process with `pid` exists on this host. EPERM means it exists but is not ours. */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Decide whether a lockfile may be reclaimed.
 *
 * `holder` is null when the file is unreadable (for example a crash between
 * `open` and `write`), in which case only its age counts.
 */
export function isLockStale(
  holder: LockHolder | null,
  ageMs: number,
  localHostname: string,
  pidAlive: (pid: number) => boolean = isPidAlive,
): boolean {
  if (holder && holder.hostname === localHostname && !pidAlive(holder.pid)) {
    return true;
  }
  return ageMs > LOCK_STALE_MS;
}

function readLockFile(lockPath: string): { holder: LockHolder | null; ageMs: number } | null {
  try {
    const st = statSync(lockPath);
    const raw = readFileSync(lockPath, "utf-8");
    return { holder: parseLockHolder(raw), ageMs: Date.now() - st.mtimeMs };
  } catch {
    return null; // Gone between checks, which is fine: the next attempt will retry.
  }
}

/**
 * Remove a stale lockfile without clobbering a live holder.
 *
 * We rename the file aside first, then confirm the content we moved is the
 * same stale lock we judged. If another process replaced the lock in the
 * window between our check and our rename, we put it back and report that we
 * did not reclaim anything.
 */
function reclaimStaleLock(lockPath: string, judged: LockHolder | null, ageMs: number): boolean {
  const aside = `${lockPath}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    renameSync(lockPath, aside);
  } catch {
    return false;
  }
  const moved = readLockFile(aside);
  const sameLock =
    moved !== null &&
    moved.holder?.pid === judged?.pid &&
    moved.holder?.startedAt === judged?.startedAt &&
    moved.holder?.hostname === judged?.hostname;
  if (!sameLock && moved !== null && moved.ageMs < LOCK_STALE_MS) {
    // We moved a fresh lock by mistake. Restore it, but never overwrite another
    // lock that appeared in the meantime.
    try {
      renameSync(aside, lockPath);
    } catch {
      /* the lock path is taken again; the restored holder will re-create it */
    }
    return false;
  }
  try {
    unlinkSync(aside);
  } catch {
    /* best effort cleanup */
  }
  console.error(
    `MindVault MCP: reclaimed stale state lock ${lockPath} ` +
      `(holder: ${judged ? `pid ${judged.pid} on ${judged.hostname}` : "unreadable"}, age ${Math.round(ageMs / 1000)}s).`,
  );
  return true;
}

/**
 * Acquire the state lock, waiting up to `timeoutMs`. Resolves with a release
 * function that must be called exactly once.
 */
export async function acquireStateFileLock(
  lockPath: string,
  timeoutMs: number = LOCK_TIMEOUT_MS,
): Promise<() => void> {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const localHost = osHostname();
  const startedMs = Date.now();
  const token: LockHolder = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    hostname: localHost,
  };

  for (;;) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify(token));
      } finally {
        closeSync(fd);
      }
      return () => releaseStateFileLock(lockPath, token);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }

    const current = readLockFile(lockPath);
    if (current && isLockStale(current.holder, current.ageMs, localHost)) {
      if (reclaimStaleLock(lockPath, current.holder, current.ageMs)) continue;
    }

    const waited = Date.now() - startedMs;
    if (waited >= timeoutMs) {
      throw new StateLockTimeoutError(lockPath, current?.holder ?? null, waited);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/** Remove the lockfile only if it still records `token` as its holder. */
export function releaseStateFileLock(lockPath: string, token: LockHolder): void {
  const current = readLockFile(lockPath);
  if (
    current?.holder &&
    current.holder.pid === token.pid &&
    current.holder.startedAt === token.startedAt &&
    current.holder.hostname === token.hostname
  ) {
    try {
      unlinkSync(lockPath);
    } catch {
      /* already gone */
    }
  }
}

/** Run `fn` while holding the cross-process state lock. */
export async function withStateFileLock<T>(
  lockPath: string,
  fn: () => T | Promise<T>,
  timeoutMs?: number,
): Promise<T> {
  const release = await acquireStateFileLock(lockPath, timeoutMs);
  try {
    return await fn();
  } finally {
    release();
  }
}
