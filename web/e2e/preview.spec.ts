import { test, expect, mockApi, watchPageErrors } from "./fixtures.js";

test.describe("resource preview", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test("opens the preview modal and syncs ?preview= to the URL", async ({ page }) => {
    const errors = watchPageErrors(page);
    await page.goto("/");

    const card = page
      .locator("li, article, div")
      .filter({ hasText: "Stellar Starter Guide" })
      .first();
    await card.getByRole("button", { name: "Preview", exact: true }).click();

    await expect(page).toHaveURL(/preview=res-guide/);
    const dialog = page.getByRole("dialog", { name: "Resource Preview" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Stellar Starter Guide")).toBeVisible();

    errors.expectNoPageErrors();
  });
});
