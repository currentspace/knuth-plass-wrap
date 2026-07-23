import { test, expect } from "@playwright/test";

import { waitForEngines } from "./helpers";

test("hyphenation toggle changes real breakpoint output", async ({ page }) => {
  await page.goto("/");
  await page.locator(".case-picker button").nth(2).click();
  await waitForEngines(page);

  const withHyphens = await page
    .locator("[data-hyphenated='true']")
    .count();
  expect(withHyphens).toBeGreaterThan(0);

  await page.locator('input[type="checkbox"]').uncheck();
  await waitForEngines(page);
  await expect(page.locator("[data-hyphenated='true']")).toHaveCount(0);
  await expect(page.locator(".justif-hyphen")).toHaveCount(0);
});
