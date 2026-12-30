import { test, expect } from "@playwright/test";

import { waitForEngines } from "./helpers";

test.describe("comparison site smoke tests", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("serves software, pattern and font credits", async ({ page, request }) => {
    const notices = await page.getByRole("link", { name: "software and dictionary notices" }).getAttribute("href");
    expect(notices).toBe("/THIRD_PARTY_NOTICES.txt");
    const text = await (await request.get("/THIRD_PARTY_NOTICES.txt")).text();
    expect(text).toContain("HarfBuzz developers");
    expect(text).toContain("Hypher");
    expect(text).toContain("tries/fi.bin");
    expect(await (await request.get("/fonts/OFL.txt")).text()).toContain("EB Garamond");
    if (process.env.KP_TEST_PREVIEW === "1") {
      expect(await (await request.get("/justif-LICENSE.txt")).text()).toContain("Lyall Cooper");
    }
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
