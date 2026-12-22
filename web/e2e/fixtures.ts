import { test as base, expect, type Page } from "@playwright/test";

/** Public Stellar test address used only as a fixture value; never a real wallet. */
export const TEST_ADDRESS = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";

export const CATALOG = [
  {
    id: "res-guide",
    title: "Stellar Starter Guide",
    description: "A short guide to paying for resources on Stellar.",
    price: "0.10",
    resourceType: "file",
    mimeType: "application/pdf",
    verificationStatus: "verified",
    publisherWallet: TEST_ADDRESS,
    walletAddress: TEST_ADDRESS,
    onchainStatus: "registered",
    onchainTxHash: null,
    contentHash: null,
    thumbnailUrl: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    accessUrl: "/resources/res-guide",
  },
  {
    id: "res-link",
    title: "Community Link Pack",
    description: "Curated links for builders.",
    price: "0.25",
    resourceType: "link",
    mimeType: null,
    verificationStatus: "pending",
    publisherWallet: TEST_ADDRESS,
    walletAddress: TEST_ADDRESS,
    onchainStatus: "none",
    onchainTxHash: null,
    contentHash: null,
    thumbnailUrl: null,
    createdAt: "2026-01-02T00:00:00.000Z",
    accessUrl: "/resources/res-link",
  },
];

/**
 * Injects a Freighter-compatible `window.freighterApi` before any app script
 * runs. Signing methods can be made to reject via `window.__freighterReject`.
 */
export async function injectFreighter(page: Page, opts: { rejectSignatures?: boolean } = {}) {
  await page.addInitScript(
    ({ address, reject }) => {
      const api = {
        isConnected: async () => true,
        getPublicKey: async () => address,
        getAddress: async () => ({ address }),
        requestAccess: async () => ({ address }),
        getNetworkDetails: async () => ({
          network: "TESTNET",
          networkPassphrase: "Test SDF Network ; September 2015",
        }),
        signTransaction: async () => {
          if (reject) throw new Error("User rejected the signature request");
          return { signedTxXdr: "", signerAddress: address };
        },
        signAuthEntry: async () => {
          if (reject) throw new Error("User rejected the signature request");
          return { signedAuthEntry: "", signerAddress: address };
        },
      };
      Object.defineProperty(window, "freighterApi", { value: api, configurable: true });
    },
    { address: TEST_ADDRESS, reject: !!opts.rejectSignatures },
  );
}

/** Serves the catalog and resource meta from route interception (no backend needed). */
export async function mockApi(page: Page) {
  await page.route(/\/resources(\?.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    const search = url.searchParams.get("search")?.toLowerCase() ?? "";
    const items = CATALOG.filter((r) => r.title.toLowerCase().includes(search));
    await route.fulfill({ json: items });
  });
  await page.route(/\/resources\/[^/]+\/meta(\?.*)?$/, async (route) => {
    const id = route.request().url().split("/resources/")[1].split("/meta")[0];
    const item = CATALOG.find((r) => r.id === id);
    if (!item) return route.fulfill({ status: 404, json: { error: "Not found" } });
    await route.fulfill({ json: item });
  });
  await page.route(/\/registry\/status(\?.*)?$/, (route) =>
    route.fulfill({ json: { resourceCount: CATALOG.length } }),
  );
}

/**
 * Fails the test when the page logs a console error or throws an uncaught
 * exception. Call `expectNoPageErrors()` at the end of a test.
 */
export function watchPageErrors(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console.error: ${msg.text()}`);
  });
  return {
    expectNoPageErrors() {
      expect(problems, "uncaught exceptions or console errors").toEqual([]);
    },
  };
}

export const test = base;
export { expect };
