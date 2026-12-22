import { test, expect, mockApi, injectFreighter, watchPageErrors } from "./fixtures.js";

test.describe("mocked x402 checkout", () => {
  test("user-rejected signature shows an error and does not unlock the resource", async ({
    page,
  }) => {
    await mockApi(page);
    await injectFreighter(page, { rejectSignatures: true });
    const errors = watchPageErrors(page);

    // Challenge: the first request returns 402 with a payment requirement.
    await page.route(/\/resources\/res-guide$/, async (route) => {
      await route.fulfill({
        status: 402,
        headers: { "PAYMENT-REQUIRED": btoa(JSON.stringify({ accepts: [] })) },
        json: { error: "Payment required" },
      });
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await page
      .getByRole("dialog", { name: "Connect a Stellar Wallet" })
      .getByRole("button", { name: "Connect", exact: true })
      .first()
      .click();

    const card = page
      .locator("li, article, div")
      .filter({ hasText: "Stellar Starter Guide" })
      .first();
    await card.getByRole("button", { name: "Buy", exact: true }).click();

    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /Pay 0\.10 USDC/ }).click();

    await expect(dialog.getByText(/rejected|failed/i).first()).toBeVisible();
    await expect(page.getByRole("link", { name: /Open resource/i })).toHaveCount(0);
    errors.expectNoPageErrors();
  });

  // The happy path runs the real @x402/stellar client, which builds and
  // simulates a Soroban transaction against the Stellar RPC. Stubbing that
  // faithfully needs recorded RPC fixtures, so it is parked until they exist.
  test.fixme("402 -> signed retry -> 200 unlocks the resource", async () => {});
});

test.describe("offline stale catalog fallback", () => {
  test("serves the last cached catalog when the network drops", async ({ page }) => {
    await mockApi(page);
    await page.goto("/");
    await expect(page.getByText("Stellar Starter Guide")).toBeVisible();

    // Network goes away; the cache written on the first load should answer.
    await page.unroute(/\/resources(\?.*)?$/);
    await page.route(/\/resources(\?.*)?$/, (route) => route.abort("internetdisconnected"));

    await page.reload();
    await expect(page.getByText("Stellar Starter Guide")).toBeVisible();
  });
});
