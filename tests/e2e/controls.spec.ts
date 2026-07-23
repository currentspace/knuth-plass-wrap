import { test, expect } from "@playwright/test";

import { waitForEngines } from "./helpers";

test.describe("live comparison controls", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await waitForEngines(page);
  });

  test("switches fixtures and their recommended font and measure", async ({
    page,
  }) => {
    await page.locator(".case-picker button").nth(2).click();
    await waitForEngines(page);

    await expect(page.getByRole("heading", { name: "Long-word rescue" })).toBeVisible();
    await expect(page.locator("select")).toHaveValue("roboto-flex");
    await expect(page.locator('input[type="range"]').first()).toHaveValue("320");
  });

  test("changes the real font and type size for both engines", async ({
    page,
  }) => {
    await page.locator("select").selectOption("source-sans");
    await page.locator('input[type="range"]').nth(1).fill("22");
    await waitForEngines(page);

    await expect(page.locator(".local-output")).toHaveCSS(
      "font-family",
      '"Lab Source Sans 3"',
    );
    await expect(page.getByTestId("justif-output")).toHaveCSS(
      "font-size",
      "22px",
    );
  });

  test("runs custom text through both projects", async ({ page }) => {
    await page.getByText("Edit the paragraph").click();
    await page.locator("textarea").fill(
      "The quick brown fox compares two complete paragraph layout systems.",
    );
    await waitForEngines(page);

    await expect(page.locator(".local-output")).toContainText("quick brown fox");
    await expect(page.getByTestId("justif-output")).toContainText(
      "quick brown fox",
    );
  });

  test("product mode activates real wdth microtype in Roboto Flex", async ({
    page,
  }) => {
    await page.locator(".case-picker button").nth(3).click();
    await page.locator(".profile-switch button").nth(1).click();
    await waitForEngines(page);

    await expect(page.locator("[data-microtype='true']").first()).toBeVisible();
    expect(await page.locator("[data-microtype='true']").count()).toBeGreaterThan(
      0,
    );
    expect(await page.locator(".justif-seg").count()).toBeGreaterThan(0);
  });
});
