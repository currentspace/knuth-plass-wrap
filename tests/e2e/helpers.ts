import { expect, type Page } from "@playwright/test";

export const CASE_LABELS = [
  "Editorial",
  "Narrow",
  "Hyphens",
  "Width axis",
  "Rich HTML",
  "Punctuation",
] as const;

export async function waitForEngines(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="local-line"], .rich-output[data-kp-status="enhanced"]').first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator("[data-status-label]")).toHaveText("enhanced", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("justif-output")).toHaveAttribute(
    "data-justif",
    "",
  );
}
