// Measure the actual Rich HTML demo, including native fallbacks. Run against
// a built demo by default or set KP_TEST_BASE_URL to use an existing server.
import assert from "node:assert/strict";
import { chromium, firefox, webkit } from "playwright";
import { preview } from "vite";

const server = process.env.KP_TEST_BASE_URL ? null : await preview({
  configFile: false,
  build: { outDir: "dist/client" },
  preview: { host: "127.0.0.1", port: 0 },
});
const url = new URL("/?case=inline#live-lab", process.env.KP_TEST_BASE_URL ?? server.resolvedUrls.local[0]);
const widths = Array.from({ length: 15 }, (_, i) => 240 + 20 * i);
const profiles = ["matched", "product-manual", "product-english"];

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function summarize(rows) {
  const pairs = rows.filter((row) => row.local.enhanced && row.justif.enhanced);
  assert.ok(pairs.length > 0);
  const result = { widths: rows.length, paired: pairs.length, identical: pairs.filter((row) => row.match).length };
  for (const key of ["local", "justif"]) {
    const metrics = pairs.map((row) => row[key]);
    result[key] = {
      nativeWidths: rows.filter((row) => !row[key].enhanced).map((row) => row.width),
      medianWidestGap: Number(median(metrics.map((m) => m.gap)).toFixed(2)),
      shortEndings: metrics.filter((m) => m.fill < 33).length,
      hyphens: metrics.reduce((total, m) => total + m.hyphens, 0),
    };
  }
  return result;
}

async function compare(engine) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url.href, { waitUntil: "networkidle" });
    await page.locator(".break-map[data-breaks]").waitFor();
    const profileButtons = page.locator(".profile-switch button");
    for (const profile of profiles) {
      await profileButtons.nth(profile === "matched" ? 0 : 1).click();
      if (profile !== "matched") {
        await page.locator(".check-control input").setChecked(profile === "product-english");
      }
      const rows = [];
      for (const width of widths) {
        await page.locator('input[type="range"]').first().fill(String(width));
        // ResizeObserver can schedule the layout and common Range reader
        // on successive animation frames. Check the actual applied widths.
        await page.evaluate(async () => {
          await globalThis.document.fonts.ready;
          for (let frame = 0; frame < 5; frame++) await new Promise(globalThis.requestAnimationFrame);
        });
        const row = await page.evaluate(() => {
          const { document } = globalThis;
          const map = document.querySelector(".break-map[data-breaks]");
          if (!map) throw new Error("Missing or unaligned source text");
          function pane(name) {
            const root = document.querySelector(".engine-card-" + name);
            const paragraph = root.querySelector(".engine-output");
            const stats = root.querySelector(".metric-grid").dataset;
            const enhanced = paragraph.dataset.kpStatus === "enhanced" || paragraph.hasAttribute("data-justif");
            return {
              width: paragraph.getBoundingClientRect().width, enhanced,
              original: root.querySelector("[data-original-link]")?.dataset.originalLink === "true",
              gap: Number(stats.gap), fill: Number(stats.fill), hyphens: Number(stats.hyphens),
            };
          }
          return { local: pane("local"), justif: pane("justif"), match: map.dataset.shared === map.dataset.breaks };
        });
        for (const metrics of [row.local, row.justif]) {
          assert.equal(metrics.width, width);
          assert.ok(metrics.gap > 0 && metrics.fill > 0);
        }
        assert.equal(row.local.original, true);
        if (row.justif.enhanced) assert.equal(row.justif.original, false);
        rows.push({ width, ...row });
      }
      console.log(JSON.stringify({
        browser: engine.name(), version: browser.version(), profile, ...summarize(rows),
        ...(process.argv.includes("--details") ? { rows } : {}),
      }));
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

try {
  for (const engine of [chromium, firefox, webkit]) await compare(engine);
} finally {
  await server?.close();
}
