import { describe, it, expect } from "vitest";
import {
  CATALOG_SUMMARY_URI,
  RECEIPTS_RECENT_URI,
  WALLET_ACTIVE_URI,
  catalogSummaryView,
  diffWatchedState,
  parseMindvaultUri,
  pickWatchedState,
  recentReceiptsView,
  resourceUri,
  walletView,
} from "./resourceUris.js";

describe("parseMindvaultUri (#426)", () => {
  it("parses each fixed resource", () => {
    expect(parseMindvaultUri(WALLET_ACTIVE_URI)).toEqual({ kind: "wallet-active" });
    expect(parseMindvaultUri(RECEIPTS_RECENT_URI)).toEqual({ kind: "receipts-recent" });
    expect(parseMindvaultUri(CATALOG_SUMMARY_URI)).toEqual({ kind: "catalog-summary" });
  });

  it("parses a catalog id from the resource template", () => {
    expect(parseMindvaultUri("mindvault://resource/cm7x8y9z")).toEqual({
      kind: "catalog-item",
      id: "cm7x8y9z",
    });
    expect(resourceUri("cm7x8y9z")).toBe("mindvault://resource/cm7x8y9z");
  });

  it.each([
    ["an empty string", ""],
    ["a non-string", 42],
    ["an unknown host", "mindvault://nope/x"],
    ["a missing id", "mindvault://resource/"],
    ["a path in the id", "mindvault://resource/a/b"],
    ["a query in the id", "mindvault://resource/a?x=1"],
    ["a dot-only id", "mindvault://resource/.."],
    ["an overlong id", `mindvault://resource/${"a".repeat(129)}`],
  ])("rejects %s with an invalid result", (_label, uri) => {
    expect(parseMindvaultUri(uri).kind).toBe("invalid");
  });

  it("names the accepted forms in the rejection reason", () => {
    const parsed = parseMindvaultUri("mindvault://unknown/thing");
    expect(parsed.kind).toBe("invalid");
    if (parsed.kind === "invalid") {
      expect(parsed.reason).toContain("mindvault://resource/{id}");
      expect(parsed.reason).toContain(WALLET_ACTIVE_URI);
    }
  });
});

describe("redaction (#426)", () => {
  const secret = "S" + "A".repeat(55);

  it("wallet view carries only the public key, never a secret field", () => {
    const view = walletView({ publicKey: "GABC", secretKey: secret, apiKey: "k" } as {
      publicKey: string;
    });
    expect(view).toEqual({ publicKey: "GABC" });
    expect(JSON.stringify(view)).not.toContain(secret);
  });

  it("wallet view reports null when no wallet is active", () => {
    expect(walletView(null)).toEqual({ publicKey: null });
  });

  it("recent receipts omit profile names and receipt references", () => {
    const [view] = recentReceiptsView([
      {
        resourceId: "r1",
        title: "T",
        amount: "1.00",
        network: "stellar:testnet",
        timestamp: "2026-01-01T00:00:00.000Z",
        txHash: "abc",
        profile: "buyer.alice",
        receiptRef: "ref-9",
      } as never,
    ]);
    expect(Object.keys(view).sort()).toEqual(
      ["amount", "network", "resourceId", "timestamp", "title", "txHash"].sort(),
    );
  });

  it("catalog summary exposes counts and a short sample only", () => {
    const items = Array.from({ length: 15 }, (_, i) => ({
      id: `id-${i}`,
      title: `Title ${i}`,
      description: "private long text",
      accessUrl: "https://gated.example/x",
      verificationStatus: i % 2 === 0 ? "verified" : "pending",
    }));
    const summary = catalogSummaryView(items);
    expect(summary.count).toBe(15);
    expect(summary.verified).toBe(8);
    expect(summary.sample).toHaveLength(10);
    expect(JSON.stringify(summary)).not.toContain("gated.example");
    expect(JSON.stringify(summary)).not.toContain("private long text");
  });
});

describe("change detection (#426)", () => {
  it("picks only watched fields from a metadata payload", () => {
    const state = pickWatchedState({ price: "5.00", accessUrl: "https://x", title: "T" });
    expect(Object.keys(state)).not.toContain("accessUrl");
    expect(state.price).toBe("5.00");
    expect(state.listed).toBeNull();
  });

  it("reports each field that changed and nothing else", () => {
    const before = pickWatchedState({ price: "5.00", verificationStatus: "pending", title: "T" });
    const after = pickWatchedState({ price: "6.00", verificationStatus: "verified", title: "T" });
    const changes = diffWatchedState(before, after).map((c) => c.field);
    expect(changes.sort()).toEqual(["price", "verificationStatus"]);
  });

  it("reports no change for identical payloads", () => {
    const state = pickWatchedState({ price: "5.00" });
    expect(diffWatchedState(state, pickWatchedState({ price: "5.00" }))).toEqual([]);
  });
});
