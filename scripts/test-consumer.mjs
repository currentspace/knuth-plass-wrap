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
  let fontRequests = 0;
  let absentRequests = 0;
  let germanRequests = 0;
  const dictionaries = [];
  page.on("request", (request) => {
    if (request.url().endsWith(".bin")) dictionaries.push(new URL(request.url()).pathname);
  });
  await page.route("**/absent.ttf", (route) => ++absentRequests === 1 ?
    route.fulfill({ status: 404 }) :
    route.fulfill({ contentType: "font/ttf", body: readFileSync("wasm/tests/fixtures/DMMono-Regular.ttf") }));
  await page.route("**/de-*.bin", (route) => ++germanRequests === 1 ?
    route.fulfill({ status: 503 }) : route.continue());
  await page.route("**/missing/en.bin", (route) =>
    route.fulfill({ contentType: "text/html", body: "<html></html>" }),
  );
  const woff2 = Buffer.from(await compress(readFileSync("wasm/tests/fixtures/DMMono-Regular.ttf")));
  await page.route("**/font.woff2", (route) => {
    fontRequests++;
    return route.fulfill({ contentType: "font/woff2", body: woff2 });
  });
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
  assert.equal(await page.locator(".hook").textContent(), expected.join("|"));
  assert.deepEqual(await page.evaluate(() => globalThis.fixture.share()), ["enhanced", "enhanced", 4]);
  assert.equal(fontRequests, 1, "React, HTML and italic CSS should share one WOFF2 download");
  const clear = async (faces = 0) => {
    await page.evaluate(() => globalThis.fixture.render(null));
    await page.waitForFunction((size) => !globalThis.document.querySelector("main").textContent &&
      globalThis.document.fonts.size === size, faces, { timeout: 3000 });
  };
  await clear(2);
  assert.equal(await page.evaluate(() => {
    globalThis.fixture.release();
    return globalThis.document.fonts.size;
  }), 0, "Last owner must release the scoped faces");
  const render = async (props, status) => {
    await page.evaluate((next) => globalThis.fixture.render({ ...next, lineWidth: 340 }), props);
    await page.locator(`.retry[data-kp-status="${status}"]`).waitFor({ timeout: 4000 });
  };
  await render({ fontData: null, fontUrl: "/absent.ttf" }, "enhanced");
  assert.equal(absentRequests, 2);
  await clear();
  await render({ lang: "hi-IN" }, "enhanced");
  await clear();
  await render({ lang: "de", hyphenate: false }, "enhanced");
  await clear();
  assert.equal(dictionaries.length, 2, "Only the deliberate HTML and shared English file");
  await render({ lang: "de-AT" }, "native");
  assert.match(await page.locator(".retry").getAttribute("data-kp-message"), /503/);
  await clear();
  await render({ lang: "de-AT" }, "enhanced");
  assert.equal(germanRequests, 2);
  await clear();
  await page.evaluate(() => globalThis.fixture.live());
  const current = () => page.evaluate(() => [
    ...globalThis.fixture.status(),
    globalThis.document.querySelector(".live")?.dataset.kpStatus,
    globalThis.document.querySelector(".hook")?.textContent,
  ]);
  await page.locator(".live [data-kp-break]").first().waitFor({ timeout: 4000 });
  const enhanced = ["enhanced", "enhanced", "enhanced", "kah-|vi"];
  assert.deepEqual(await current(), enhanced);
  // Replace a primary fallback with an exact dictionary while all four
  // renderers are mounted and the width and text stay unchanged.
  for (const file of ["en", "fi"]) {
    await page.evaluate((bytes) => globalThis.fixture.replace(bytes),
      Array.from(readFileSync("dist/wasm/hyphenation/" + file + ".bin")));
    const expectedState = file === "fi" ? enhanced : ["native", "native", "native", "kahvi"];
    await page.waitForFunction(([status, text]) => globalThis.fixture.status().every((s) => s === status)
      && globalThis.document.querySelector(".live")?.dataset.kpStatus === status
      && globalThis.document.querySelector(".hook")?.textContent === text,
    [expectedState[0], expectedState[3]], { timeout: 4000 });
    assert.deepEqual(await current(), expectedState);
  }
  await page.evaluate(() => globalThis.fixture.release());
  await clear();
  assert.deepEqual(errors, []);
  console.log("Bundled font sharing, dictionary loading and live replacement passed");
} finally {
  await browser?.close();
  await server.close();
}
