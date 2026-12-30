// Exercise the built package exactly as a plain site would.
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
      await page.route("**/noto.ttf", (route) =>
        route.fulfill({ contentType: "font/ttf", body: readFileSync("fonts/NotoSans[wdth,wght].ttf") }));
      await page.route("**/flex.ttf", (route) =>
        route.fulfill({ contentType: "font/ttf", body: readFileSync("fonts/RobotoFlex-VariableFont.ttf") }));
      await page.route("**/mono.ttf", (route) =>
        route.fulfill({ contentType: "font/ttf", body: readFileSync("fonts/DMMono-Regular.ttf") }));
      let spanishRequests = 0;
      await page.route("**/hyphenation/es.bin", (route) => ++spanishRequests === 1 ?
        route.fulfill({ status: 503 }) : route.continue());
      let germanRequests = 0;
      let retryFontRequests = 0;
      await page.route("**/hyphenation/de.bin", (route) => ++germanRequests === 1 ?
        route.fulfill({ status: 503 }) : route.continue());
      await page.route("**/retry.ttf", (route) => ++retryFontRequests === 1 ?
        route.fulfill({ status: 503 }) :
        route.fulfill({ contentType: "font/ttf", body: readFileSync("fonts/DMMono-Regular.ttf") }));
      await page.goto(server.resolvedUrls.local[0] + "article.html");
      const result = await page.evaluate(async (samples) => {
        const { document, getSelection, ClipboardEvent, DataTransfer } = globalThis;
        const { enhanceParagraph, enhanceRichParagraph, hasHyphenationData } = await import("/core.js");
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
        document.body.append(p);
        const hindi = "भारत में हिन्दी भाषा का उपयोग होता है। हिन्दी भाषा में एक सरल वाक्य।";
        p.textContent = hindi;
        p.lang = "hi";
        p.style.cssText = "font:16px/1.5 Body;width:185px";
        for (const enhance of [enhanceParagraph, enhanceRichParagraph]) {
          const controller = enhance(p, { font: "/noto.ttf", hyphenate: true });
          await controller.ready;
          check(controller.status === "enhanced", "Devanagari text should use the registered font");
          check(p.textContent === hindi && p.scrollWidth <= p.clientWidth, "Devanagari text must fit");
          controller.destroy();
        }
        p.textContent = "ABC हिन्दी";
        p.style.cssText = "font: 25px/1.5 Body; width: 104px";
        for (const enhance of [enhanceParagraph, enhanceRichParagraph]) {
          const mixed = enhance(p, { font: "/noto.ttf" });
          await mixed.ready;
          check(mixed.status === "enhanced" && p.scrollWidth <= p.clientWidth, "Mixed Indic and Latin scripts");
          mixed.destroy();
        }
        p.textContent = "A variable width font";
        p.style.cssText = "font: 25px/1.5 Body; font-stretch: condensed; width: 201px";
        const varied = enhanceParagraph(p, { font: "/flex.ttf" });
        await varied.ready;
        check(varied.status === "enhanced" && p.children.length === 1, "Fit using 75% font stretch");
        check(p.firstChild.style.fontVariationSettings.includes("75"), "Use the measured axis for rendering");
        p.style.fontStretch = "normal";
        varied.refresh();
        check(p.children.length > 1, "Restore normal width after a style change");
        varied.destroy();
        p.style.cssText = "font: 16px/1.5 Body";
        p.lang = "fi";
        p.style.width = "39px";
        for (const cut of [1, 3, 4]) {
          p.innerHTML = '<a href="#kahvi">' + "kahvi".slice(0, cut) + "</a>" + "kahvi".slice(cut);
          const link = p.firstChild;
          const divided = enhanceRichParagraph(p, { font: "/mono.ttf", hyphenate: true });
          await divided.ready;
          check(divided.status === "enhanced" && divided.layout.lines.length === 2 &&
            p.querySelector("[data-kp-auto]"), "Hyphenation across a link at " + cut + ": " + divided.reason?.message);
          check(p.firstChild === link && p.textContent === "kahvi", "Preserve link and original spelling");
          p.style.width = "100px";
          await divided.refresh();
          check(!p.querySelector("[data-kp-auto]"), "Remove the hyphen on reflow");
          divided.destroy();
          p.style.width = "39px";
        }
        p.textContent = "Ein kleiner Test";
        p.lang = "de-DE";
        p.style.width = "400px";
        const retry = enhanceRichParagraph(p, { font: "/retry.ttf" });
        await retry.ready;
        check(retry.reason?.code === "font-unavailable", "Missing font should leave native text");
        await retry.refresh();
        check(retry.status === "enhanced", "Retry font on explicit refresh");
        retry.destroy();
        const dict = enhanceRichParagraph(p, { font: "/retry.ttf", hyphenate: true });
        await dict.ready;
        check(dict.status === "enhanced" && !hasHyphenationData("de"), "Failed dictionary should allow authored breaks");
        await dict.refresh();
        check(dict.status === "enhanced" && hasHyphenationData("de"), "Retry dictionary on explicit refresh");
        dict.destroy();
        p.lang = "es";
        p.style.hyphens = "none";
        const plain = enhanceParagraph(p, { font: "/mono.ttf", hyphenate: true });
        await plain.ready;
        check(plain.status === "enhanced" && !hasHyphenationData("es"), "CSS should opt out of dictionary loads");
        p.style.hyphens = "manual";
        plain.refresh();
        for (let n = 0; n < 120 && !plain.reason?.includes("503"); n++) await new Promise(globalThis.requestAnimationFrame);
        check(plain.status === "native" && plain.reason?.includes("503"), "Keep native text on download failure");
        plain.refresh();
        for (let n = 0; n < 120 && plain.status !== "enhanced"; n++) await new Promise(globalThis.requestAnimationFrame);
        check(plain.status === "enhanced" && hasHyphenationData("es"), "Recover plain layout on explicit retry");
        p.lang = "de-DE";
        plain.refresh();
        check(p.firstChild.lang === "de-DE", "Apply a changed language on refresh");
        plain.destroy();
        p.removeAttribute("style");
        p.removeAttribute("lang");
        p.innerHTML = 'Keep <a href="/article.html">this link</a>.';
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
      assert.equal(spanishRequests, 2);
      assert.equal(germanRequests, 2);
      assert.equal(retryFontRequests, 2);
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
