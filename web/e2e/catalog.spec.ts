import { test, expect, mockApi, watchPageErrors } from "./fixtures.js";

test.describe("catalog browsing", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test("renders mocked catalog cards without page errors", async ({ page }) => {
    const errors = watchPageErrors(page);
    await page.goto("/");

    await expect(page.getByText("Stellar Starter Guide")).toBeVisible();
    await expect(page.getByText("Community Link Pack")).toBeVisible();
    errors.expectNoPageErrors();
  });

  test("search syncs to the URL and filters results", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("textbox", { name: "Search resources" }).fill("guide");

    await expect(page).toHaveURL(/search=guide/);
    await expect(page.getByText("Stellar Starter Guide")).toBeVisible();
    await expect(page.getByText("Community Link Pack")).toHaveCount(0);
  });

  test("reloading a filtered URL restores the filter", async ({ page }) => {
    await page.goto("/?search=link");
    await expect(page.getByRole("textbox", { name: "Search resources" })).toHaveValue("link");
    await expect(page.getByText("Community Link Pack")).toBeVisible();
    await expect(page.getByText("Stellar Starter Guide")).toHaveCount(0);
  });
});
