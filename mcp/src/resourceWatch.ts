/**
 * Subscription registry behind `resources/subscribe` (#426).
 *
 * Each subscribed catalog entry keeps a baseline of its watched fields. A timer
 * re-reads every subscribed entry and calls `notify` with its URI when a watched
 * field changed. Transport is injected, so the registry is testable without a
 * network or a real timer.
 *
 * A failed read leaves the baseline alone. A transient outage is not reported
 * as a change, and the next successful read compares against the last good state.
 */

import {
  diffWatchedState,
  pickWatchedState,
  resourceUri,
  type WatchedChange,
  type WatchedState,
} from "./resourceUris.js";

export interface ResourceWatchOptions {
  /** Fetch the public metadata payload for one catalog id. Rejects when unavailable. */
  fetchMeta: (id: string) => Promise<unknown>;
  /** Emit `notifications/resources/updated` for a URI. */
  notify: (uri: string) => Promise<void>;
  onError?: (error: unknown) => void;
}

export class ResourceWatchRegistry {
  private readonly baselines = new Map<string, WatchedState>();

  constructor(private readonly options: ResourceWatchOptions) {}

  get size(): number {
    return this.baselines.size;
  }

  isWatching(id: string): boolean {
    return this.baselines.has(id);
  }

  /**
   * Start watching an id. Reads the baseline now, so a bad id fails the
   * subscribe request instead of being accepted silently.
   */
  async subscribe(id: string): Promise<void> {
    const meta = await this.options.fetchMeta(id);
    this.baselines.set(id, pickWatchedState(meta));
  }

  unsubscribe(id: string): boolean {
    return this.baselines.delete(id);
  }

  /**
   * Re-read every subscribed entry once. Returns the ids whose watched fields
   * changed. Notifications are sent for those ids; a failing notify does not
   * stop the other entries being checked.
   */
  async tick(): Promise<Array<{ id: string; changes: WatchedChange[] }>> {
    const updated: Array<{ id: string; changes: WatchedChange[] }> = [];
    for (const id of [...this.baselines.keys()]) {
      let meta: unknown;
      try {
        meta = await this.options.fetchMeta(id);
      } catch (err) {
        this.options.onError?.(err);
        continue;
      }
      const next = pickWatchedState(meta);
      const prev = this.baselines.get(id);
      this.baselines.set(id, next);
      if (!prev) continue;
      const changes = diffWatchedState(prev, next);
      if (changes.length === 0) continue;
      updated.push({ id, changes });
      try {
        await this.options.notify(resourceUri(id));
      } catch (err) {
        this.options.onError?.(err);
      }
    }
    return updated;
  }

  /** Run `tick` on an interval. The timer is unref'd and never keeps the process alive. */
  start(intervalMs: number): () => void {
    const timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }
}

/** Read the watch interval from MINDVAULT_RESOURCE_WATCH_MS. Defaults to 30s, floor 5s. */
export const DEFAULT_RESOURCE_WATCH_MS = 30_000;
export const MIN_RESOURCE_WATCH_MS = 5_000;

export function resolveResourceWatchMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_RESOURCE_WATCH_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_RESOURCE_WATCH_MS;
  return Math.max(MIN_RESOURCE_WATCH_MS, Math.floor(parsed));
}
