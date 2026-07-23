import { test, expect } from "@playwright/test";

import { CASE_LABELS, waitForEngines } from "./helpers";

test("every comparison fixture renders in both engines", async ({ page }) => {
  await page.goto("/");

  for (let index = 0; index < CASE_LABELS.length; index++) {
    await page.locator(".case-picker button").nth(index).click();
    await waitForEngines(page);
    expect(await page.getByTestId("local-line").count()).toBeGreaterThan(0);
    await expect(page.getByTestId("justif-output")).not.toBeEmpty();
  }
});
