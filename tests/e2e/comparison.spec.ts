import { expect, test } from "@playwright/test";
import { waitForEngines } from "./helpers";

test("shows measured link identity and the effect of inline edges", async ({ page }) => {
  await page.goto("/?case=inline#live-lab");
  await waitForEngines(page);
  const local = page.locator(".rich-output");
  const original = await local.locator("a").elementHandle();
  const map = page.locator(".break-map");
  await expect(page.locator(".engine-card-local [data-original-link=true]")).toContainText("Original link");
  await expect(page.locator(".engine-card-justif [data-original-link=false]")).toContainText("Cloned link");
  await expect(map).toHaveAttribute("data-shared", "5");
  await expect(map).toHaveAttribute("data-breaks", "5");
  await expect(map.locator("i[data-a=true][data-b=true]")).toHaveCount(5);
  const edges = page.getByLabel("Add padding and a border to code");
  await edges.check();
  await expect(local).toHaveAttribute("data-kp-status", "enhanced");
  await expect(page.getByTestId("justif-output")).toHaveAttribute("data-justif", "");
  await expect(local.locator("code")).toHaveCSS("border-left-width", "1px");
  await expect(page.getByTestId("justif-output").locator("code")).toHaveCSS("border-left-width", "1px");
  await edges.uncheck();
  await waitForEngines(page);
  expect(await original?.evaluate((a) => a.isConnected)).toBe(true);
});

test("toggles automatic patterns in both HTML renderers", async ({ page }) => {
  await page.goto("/?case=inline#live-lab");
  await waitForEngines(page);
  const patterns = page.locator(".check-control input");
  await expect(patterns).toBeDisabled();
  await page.locator(".profile-switch button").last().click();
  await expect(patterns).toBeEnabled();
  await page.locator('input[type="range"]').first().fill("240");
  await expect(page.locator(".break-map i[data-a=true][data-b=false]").first()).toBeVisible();
  await expect(page.locator(".break-map i[data-a=false][data-b=true]").first()).toBeVisible();
  await expect(page.locator(".justif-hyphen").first()).toBeAttached();
  await expect(page.locator(".rich-output [data-kp-auto]").first()).toBeVisible();
  await patterns.uncheck();
  await expect(page.locator(".rich-output [data-kp-part]")).toHaveCount(0);
  await expect(page.locator(".justif-hyphen")).toHaveCount(0);
  await expect(page.locator(".break-map[data-breaks]")).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.locator("#tex").scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test("checks TeX line advances and the React preview in the browser", async ({ page }) => {
  await page.goto("/#tex");
  const panel = page.locator("#tex");
  for (const tab of await panel.locator(".tex-tabs button").all()) {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-pressed", "true");
    await expect(panel.locator(".tex-stats")).toHaveAttribute("data-exact", "15");
    await panel.getByRole("button", { name: "260", exact: true }).click();
    await expect(panel.locator("caption")).toContainText("260 px column");
    await expect(panel.locator(".tex-preview p")).toHaveAttribute("data-kp-status", "enhanced");
    await expect(panel.locator("[data-match=false]")).toHaveCount(0);
    const differences = await panel.locator("tbody td:last-child").allTextContents();
    expect(differences.length).toBeGreaterThan(1);
    expect(Math.max(...differences.map(Number))).toBeLessThan(0.01);
  }
});

test("starts the TeX preview at a readable width on phones", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 820 });
  await page.goto("/#tex");
  await expect(page.locator(".tex-preview p")).toHaveAttribute("data-kp-status", "enhanced");
  for (const selector of [".tex-preview", ".tex-lines"]) {
    expect(await page.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test("shows optical margins, variable widths and browser font stacks", async ({ page }) => {
  await page.goto("/#typography");
  const lab = page.locator("#typography");
  const paragraph = lab.locator(".type-column p");
  const first = paragraph.locator("[data-kp-line-index]").first();
  await expect(paragraph).toHaveAttribute("data-kp-status", "enhanced");
  await expect(first).toHaveCSS("margin-inline-start", /^-/);
  await expect(paragraph.locator('[style*="wdth"]').first()).toBeVisible();
  await lab.getByLabel("Hang punctuation").uncheck();
  await expect(first).toHaveCSS("margin-inline-start", "0px");
  await lab.getByLabel("Adjust glyph width").uncheck();
  await expect(paragraph.locator('[style*="wdth"]')).toHaveCount(0);
  await lab.getByRole("button", { name: "CSS stack" }).click();
  await expect(paragraph).toHaveAttribute("data-kp-status", "enhanced");
  await expect(first).toHaveCSS("font-family", /Georgia/);
  await lab.getByRole("button", { name: "Japanese" }).click();
  await expect(paragraph).toHaveAttribute("data-kp-status", "enhanced");
  const link = await paragraph.locator("a").elementHandle();
  await lab.getByRole("button", { name: "265 px" }).click();
  await expect(paragraph).toHaveCSS("width", "265px");
  await expect(paragraph.locator("wbr[data-kp-discretionary]").first()).toBeAttached();
  expect(await link?.evaluate((a) => a.isConnected)).toBe(true);
  await lab.getByRole("button", { name: "Arabic" }).click();
  await expect(paragraph).toHaveAttribute("dir", "rtl");
  await expect(paragraph).toHaveAttribute("data-kp-status", "enhanced");
});
