import { test, expect } from "@playwright/test";

import { CASE_LABELS, waitForEngines } from "./helpers";

test("desktop fixtures stay within the comparison frame", async ({ page }) => {
  await page.goto("/");

  for (let index = 0; index < CASE_LABELS.length; index++) {
    await page.locator(".case-picker button").nth(index).click();
    await waitForEngines(page);
    const worstOverflow = await page.locator('[data-testid="local-line"], .rich-output[data-kp-status="enhanced"]').evaluateAll(
      (lines) =>
        Math.max(
          0,
          ...lines.map(
            (line) => {
              const range = document.createRange();
              range.selectNodeContents(line);
              return range.getBoundingClientRect().right - line.getBoundingClientRect().right;
            },
          ),
        ),
    );
    expect(worstOverflow).toBeLessThan(0.5);
  }
});

test("mobile layout contains wide comparison locally, not globally", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await waitForEngines(page);

  const dimensions = await page.evaluate(() => {
    const comparison = document.querySelector(".comparison-overflow");
    if (!(comparison instanceof HTMLElement)) {
      throw new Error("Comparison overflow container is missing");
    }
    return {
      pageWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      comparisonWidth: comparison.scrollWidth,
      comparisonViewport: comparison.clientWidth,
    };
  });
  expect(dimensions.pageWidth).toBe(dimensions.viewportWidth);
  expect(dimensions.comparisonWidth).toBeGreaterThan(
    dimensions.comparisonViewport,
  );
});
