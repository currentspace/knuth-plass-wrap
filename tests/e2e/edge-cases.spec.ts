import { test, expect } from "@playwright/test";

import { CASE_LABELS, waitForEngines } from "./helpers";

test.describe("comparison edge cases", () => {
  test("preserves rich inline HTML in both enhanced outputs", async ({
    page,
  }) => {
    await page.goto("/");
    await page.locator(".case-picker button").nth(4).click();
    await waitForEngines(page);

    await expect(
      page.getByTestId("justif-output").locator("a, em, strong, code"),
    ).toHaveCount(4);
    await expect(page.locator(".local-output").locator("a, em, strong, code")).toHaveCount(4);
    const output = page.locator(".rich-output");
    await expect(output).toHaveAttribute("data-kp-status", "enhanced");
    const link = await output.locator("a").elementHandle();
    await page.locator('input[type="range"]').first().fill("252");
    await expect.poll(() => link?.evaluate((node) => node.isConnected &&
      new Set(Array.from(node.getClientRects(), (rect) => Math.round(rect.top))).size >= 3)).toBe(true);
    const units = output.locator("[data-kp-line-index]");
    const last = () => units.last().getAttribute("data-kp-line-index");
    await expect.poll(async () => Number(await last())).toBeGreaterThan(7);
    const before = Number(await last());
    await page.locator('input[type="range"]').nth(1).fill("22");
    await expect.poll(async () => Number(await last())).toBeGreaterThan(before);
    await expect(output).toHaveAttribute("data-kp-status", "enhanced");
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
