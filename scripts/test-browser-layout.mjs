// Exercise the built package exactly as a plain site would. All geometry
// reads live in the test. Production code only observes the content box.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright";
import { preview } from "vite";
import { COMPARISON_CASES, COMPARISON_FONTS } from "../src/demo/comparison-data.ts";

const fixtures = COMPARISON_CASES.map((sample) => {
  const font = COMPARISON_FONTS.find((f) => f.id === sample.recommendedFont);
  return { label: sample.shortLabel, text: sample.text, width: sample.recommendedWidth, font };
});
const server = await preview({
  configFile: false,
  preview: { host: "127.0.0.1", port: 0 },
});
try {
  for (const engine of process.argv.includes("--all") ? [chromium, firefox, webkit] : [chromium]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/article.html", (route) =>
        route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en-US"><body></body></html>' }));
      await page.route("**/font-*.ttf", (route) => {
        const index = Number(/font-(\d+)\.ttf/.exec(route.request().url())[1]);
        return route.fulfill({ contentType: "font/ttf", body: readFileSync("fonts/" + fixtures[index].font.fileLabel) });
      });
      await page.goto(server.resolvedUrls.local[0] + "article.html");
      const result = await page.evaluate(async (samples) => {
        const { document, getSelection, ClipboardEvent, DataTransfer } = globalThis;
        const { enhanceParagraph } = await import("/core.js");
        const check = (ok, message) => { if (!ok) throw new Error(message); };
        let count = 0;
        let worst = 0;
        let largestGap = 0;
        const initialFonts = document.fonts.size;
        for (const [i, sample] of samples.entries()) {
          const { font, text, width, label } = sample;
          const element = document.createElement("p");
          element.textContent = text;
          const original = element.firstChild;
          element.style.cssText = `font: ${font.weight} ${font.size}px/1.5 serif; width:${width}px; padding:4px 7px`;
          document.body.append(element);
          const controller = enhanceParagraph(element, {
            font: `/font-${i}.ttf`, hyphenate: true, hz: font.hzRange,
          });
          check(element.firstChild === original, "Initial text changed during load");
          await controller.ready;
          for (const measure of [width, 237.5, 310, 363.75, 501]) {
            element.style.width = measure + "px";
            if (measure !== width) {
              const previous = element.firstChild;
              for (let retry = 0; element.firstChild === previous && retry < 20; retry++)
                await new Promise(globalThis.requestAnimationFrame.bind(globalThis));
              check(element.firstChild !== previous, "Resize did not reflow");
            }
            check(controller.status === "enhanced", label + " " + measure + " " + controller.reason);
            const lines = element.querySelectorAll("[data-kp-line]");
            check(lines.length > 1, "No lines");
            const selection = getSelection.call(globalThis);
            selection.selectAllChildren(element);
            const event = new ClipboardEvent("copy", { clipboardData: new DataTransfer(), cancelable: true, bubbles: true });
            element.dispatchEvent(event);
            check(event.clipboardData.getData("text/plain") === text, label + " copy failed");
            selection.removeAllRanges();
            for (const line of lines) {
              const range = document.createRange();
              range.selectNodeContents(line);
              const box = line.getBoundingClientRect();
              const edge = Math.max(...Array.from(range.getClientRects(), (rect) => rect.right));
              const overflow = edge - box.right;
              if (overflow > worst) worst = overflow;
              if (line.style.textAlign === "justify") largestGap = Math.max(largestGap, -overflow);
              count++;
            }
          }
          controller.destroy();
          check(element.firstChild === original && controller.status === "destroyed", "Original node lost");
          element.remove();
        }

        const p = document.createElement("p");
        p.innerHTML = 'Keep <a href="/article.html">this link</a>.';
        document.body.append(p);
        const link = p.querySelector("a");
        const native = enhanceParagraph(p, { font: "/font-0.ttf" });
        await native.ready;
        check(native.status === "native" && p.querySelector("a") === link, "Flattened a link");
        native.destroy();
        p.textContent = "Unbreakable";
        p.style.width = "10px";
        const narrow = enhanceParagraph(p, { font: "/font-0.ttf" });
        await narrow.ready;
        check(narrow.status === "native" && p.textContent === "Unbreakable", "Expected safe native fallback");
        p.style.width = "200px";
        narrow.refresh();
        check(narrow.status === "enhanced", "Did not recover at wider measure");
        narrow.destroy();
        p.style.width = "450px";
        p.textContent = "First line\nSecond line";
        const normal = enhanceParagraph(p, { font: "/font-0.ttf" });
        await normal.ready;
        check(p.children.length === 1, "HTML formatting whitespace created a break");
        p.style.whiteSpace = "pre-line";
        normal.refresh();
        check(p.children.length === 2 && p.firstChild.dataset.kpLine === "hard", "Hard break lost");
        p.textContent = "The page owner changed this content.";
        normal.destroy();
        check(p.textContent === "The page owner changed this content.", "Overwrote an external edit");
        const cancelled = enhanceParagraph(p, { font: "/font-0.ttf" });
        cancelled.destroy();
        await cancelled.ready;
        check(cancelled.status === "destroyed" && !p.children.length, "Rendered after disposal");
        const first = enhanceParagraph(p, { font: "/font-0.ttf" });
        const q = p.cloneNode(true);
        document.body.append(q);
        const second = enhanceParagraph(q, { font: "/font-0.ttf" });
        await Promise.all([first.ready, second.ready]);
        check(document.fonts.size === initialFonts + 1, "Duplicate font faces");
        first.destroy();
        second.refresh();
        check(second.status === "enhanced", "Released a shared handle early");
        second.destroy();
        await Promise.resolve();
        check(document.fonts.size === initialFonts, "Scoped font leak");
        return { count, worst, largestGap };
      }, fixtures);
      console.log(engine.name(), result);
      assert.deepEqual(errors, []);
      assert.ok(result.worst < 0.5, "Right edge overflow exceeds 0.5 CSS px");
      assert.ok(result.largestGap < 0.5, "Justified line ends too early");
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
