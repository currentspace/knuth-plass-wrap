import { test, expect } from "@playwright/test";

import { waitForEngines } from "./helpers";

test.describe("comparison site smoke tests", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("loads the editorial comparison and both comparison builds", async ({
    page,
  }) => {
    await expect(page).toHaveTitle(/knuth-plass-wrap .*LuaLaTeX.*Justif/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Knuth–Plass in the browser.",
    );
    await waitForEngines(page);
    await expect(page.getByTestId("local-line")).toHaveCount(9);
    await expect(page.locator(".metric-grid")).toHaveCount(2);
    await expect(
      page.locator(".case-picker").getByRole("button"),
    ).toHaveCount(6);
  });

  test("uses the repository-bundled Literata font on both outputs", async ({
    page,
  }) => {
    await waitForEngines(page);
    const localFamily = await page
      .locator(".local-output")
      .evaluate((element) => getComputedStyle(element).fontFamily);
    const justifFamily = await page
      .getByTestId("justif-output")
      .evaluate((element) => getComputedStyle(element).fontFamily);
    expect(localFamily).toContain("Lab Literata");
    expect(justifFamily).toContain("Lab Literata");
  });
});
