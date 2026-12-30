// Bundle the public package as an application so asset resolution and
// React Suspense are exercised together, independently of the demo.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { build, preview } from "vite";
import { compress } from "woff2-encoder";

const config = {
  root: resolve("tests/consumer"),
  configFile: false,
  logLevel: "error",
};
await build(config);
const server = await preview({ ...config, preview: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => {
    console.error(error);
    errors.push(error.message);
  });
  await page.route("**/absent.ttf", (route) => route.fulfill({ status: 404 }));
  await page.route("**/missing/en.bin", (route) =>
    route.fulfill({ contentType: "text/html", body: "<html></html>" }),
  );
  const woff2 = Buffer.from(await compress(readFileSync("wasm/tests/fixtures/DMMono-Regular.ttf")));
  await page.route("**/font.woff2", (route) =>
    route.fulfill({ contentType: "font/woff2", body: woff2 }),
  );
  await page.goto(server.resolvedUrls.local[0]);
  const expected = ["Extraordinary", "accomplish-", "ments require", "extraordinary", "dedication."];
  await page.locator(".responsive [data-kp-break]").first().waitFor({ timeout: 10_000 });
  for (const selector of [".single", ".map", ".compressed", ".responsive"]) {
    await page.locator(selector).waitFor({ timeout: 10_000 });
    assert.deepEqual(await page.locator(`${selector} > div`).allTextContents(), expected);
  }
  await page.locator(".responsive").evaluate((el) => { el.style.width = "400px"; });
  await page.waitForFunction(() => globalThis.document.querySelectorAll(".responsive [data-kp-break]").length === 2);
  await page.locator(".responsive").evaluate((el) => { el.style.width = "8px"; });
  await page.waitForFunction(() => !globalThis.document.querySelector(".responsive [data-kp-break]"));
  assert.equal(await page.locator(".responsive").textContent(),
    "Extraordinary accomplishments require extraordinary dedication.");
  assert.equal(await page.evaluate(() => globalThis.document.fonts.size), 3);
  assert.equal(await page.locator(".invalid").textContent(), "Available offline");
  for (const selector of [".missing", ".invalid", ".no-font"]) {
    assert.equal(await page.locator(selector).getAttribute("data-kp-status"), "native");
  }
  assert.match(await page.locator(".missing").getAttribute("data-kp-message"), /404/);
  assert.match(await page.locator(".no-font").textContent(), /Extraordinary accomplishments/);
  assert.match(await page.locator(".missing").textContent(), /Extraordinary accomplishments/);
  assert.deepEqual(errors, []);
  console.log("Bundled React font registration and English hyphenation passed");
} finally {
  await browser?.close();
  await server.close();
}
