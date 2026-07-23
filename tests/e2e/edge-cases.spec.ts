import { test, expect } from "@playwright/test";

import { CASE_LABELS, waitForEngines } from "./helpers";

test.describe("comparison edge cases", () => {
  test("preserves rich inline HTML in Justif's enhanced output", async ({
    page,
  }) => {
    await page.goto("/");
    await page.locator(".case-picker button").nth(4).click();
    await waitForEngines(page);

    await expect(
      page.getByTestId("justif-output").locator("a, em, strong, code"),
    ).toHaveCount(4);
    await expect(page.locator(".local-output").locator("a, em, strong, code")).toHaveCount(0);
  });

  test("survives rapid fixture switching without stale output", async ({
    page,
  }) => {
    await page.goto("/");
    for (let index = 0; index < CASE_LABELS.length; index++) {
      await page.locator(".case-picker button").nth(index).click();
    }
    await waitForEngines(page);

    await expect(
      page.getByRole("heading", { name: "Punctuation at the edge" }),
    ).toBeVisible();
    await expect(page.locator(".local-output")).toContainText("Good margins");
  });

  test("handles a single-word custom paragraph", async ({ page }) => {
    await page.goto("/");
    await page.getByText("Edit the paragraph").click();
    await page.locator("textarea").fill("Hello");
    await expect(page.getByTestId("local-line")).toHaveCount(1, {
      timeout: 15_000,
    });

    await expect(page.locator("[data-status-label]")).toHaveText(
      "native fallback",
    );
    await expect(page.getByTestId("justif-output")).toContainText("Hello");
  });
});
