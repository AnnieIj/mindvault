import { describe, it, expect } from "vitest";
import { ResourceWatchRegistry, resolveResourceWatchMs } from "./resourceWatch.js";

function harness(initial: Record<string, Record<string, unknown>>) {
  const meta = new Map(Object.entries(initial));
  const notified: string[] = [];
  let failNext = false;
  const registry = new ResourceWatchRegistry({
    fetchMeta: async (id) => {
      if (failNext) {
        failNext = false;
        throw new Error("transient");
      }
      const value = meta.get(id);
      if (!value) throw new Error(`no such id ${id}`);
      return value;
    },
    notify: async (uri) => {
      notified.push(uri);
    },
  });
  return {
    registry,
    notified,
    set: (id: string, value: Record<string, unknown>) => meta.set(id, value),
    failNextFetch: () => {
      failNext = true;
    },
  };
}

describe("ResourceWatchRegistry (#426)", () => {
  it("rejects a subscription to an unknown id", async () => {
    const h = harness({});
    await expect(h.registry.subscribe("missing")).rejects.toThrow("no such id");
    expect(h.registry.size).toBe(0);
  });

  it("notifies with the resource URI when the price changes", async () => {
    const h = harness({ a: { price: "5.00" } });
    await h.registry.subscribe("a");
    h.set("a", { price: "6.00" });
    const updated = await h.registry.tick();
    expect(h.notified).toEqual(["mindvault://resource/a"]);
    expect(updated[0].changes.map((c) => c.field)).toEqual(["price"]);
  });

  it("notifies when verification status or metadata changes", async () => {
    const h = harness({ a: { verificationStatus: "pending", description: "old" } });
    await h.registry.subscribe("a");
    h.set("a", { verificationStatus: "verified", description: "new" });
    await h.registry.tick();
    expect(h.notified).toEqual(["mindvault://resource/a"]);
  });

  it("does not notify when nothing watched changed", async () => {
    const h = harness({ a: { price: "5.00" } });
    await h.registry.subscribe("a");
    await h.registry.tick();
    expect(h.notified).toEqual([]);
  });

  it("keeps the baseline when a read fails, so an outage is not reported as a change", async () => {
    const h = harness({ a: { price: "5.00" } });
    await h.registry.subscribe("a");
    h.failNextFetch();
    await h.registry.tick();
    expect(h.notified).toEqual([]);
    await h.registry.tick();
    expect(h.notified).toEqual([]);
  });

  it("stops notifying after unsubscribe", async () => {
    const h = harness({ a: { price: "5.00" } });
    await h.registry.subscribe("a");
    expect(h.registry.unsubscribe("a")).toBe(true);
    h.set("a", { price: "9.00" });
    await h.registry.tick();
    expect(h.notified).toEqual([]);
  });
});

describe("resolveResourceWatchMs", () => {
  it("defaults to 30s and enforces a 5s floor", () => {
    expect(resolveResourceWatchMs(undefined)).toBe(30_000);
    expect(resolveResourceWatchMs("1000")).toBe(5_000);
    expect(resolveResourceWatchMs("12000")).toBe(12_000);
    expect(resolveResourceWatchMs("soon")).toBe(30_000);
  });
});
