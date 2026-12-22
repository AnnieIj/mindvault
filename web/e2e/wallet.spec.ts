import {
  test,
  expect,
  mockApi,
  injectFreighter,
  TEST_ADDRESS,
  watchPageErrors,
} from "./fixtures.js";

test.describe("wallet connect (mocked Freighter)", () => {
  test("connects through the Freighter adapter and shows the address", async ({ page }) => {
    await mockApi(page);
    await injectFreighter(page);
    const errors = watchPageErrors(page);

    await page.goto("/");
    await page.getByRole("button", { name: "Connect wallet" }).click();

    const selector = page.getByRole("dialog", { name: "Connect a Stellar Wallet" });
    await expect(selector).toBeVisible();
    await selector.getByRole("button", { name: "Connect", exact: true }).first().click();

    await expect(page.getByRole("button", { name: "Disconnect wallet" })).toBeVisible();
    await expect(page.getByText(TEST_ADDRESS.slice(0, 4), { exact: false }).first()).toBeVisible();
    errors.expectNoPageErrors();
  });
});
