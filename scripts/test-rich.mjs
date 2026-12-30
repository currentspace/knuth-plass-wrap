import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, firefox, webkit } from "playwright";
import { renderToString } from "react-dom/server";
import { build, preview } from "vite";
import { COMPARISON_CASES } from "../src/demo/comparison-data.ts";
import { article } from "./rich-fixture.mjs";

const config = { root: resolve("tests/rich"), configFile: false, logLevel: "error" };
await build(config);
const markup = renderToString(article());
const html = readFileSync("tests/rich/dist/index.html", "utf8").replace("<main></main>", "<main>" + markup + "</main>");
const server = await preview({ ...config, preview: { host: "127.0.0.1", port: 0 } });
try {
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/article.html", (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.route("**/missing.ttf", (route) => route.fulfill({ status: 404 }));
      for (const [name, file] of [["body", "SourceSans3[wght]"], ["mono", "DMMono-Regular"]]) {
        await page.route("**/" + name + ".ttf", (route) =>
          route.fulfill({ contentType: "font/ttf", body: readFileSync("fonts/" + file + ".ttf") }));
      }
      await page.goto(server.resolvedUrls.local[0] + "article.html");
      await page.waitForFunction(() => globalThis.fixture);
      assert.equal(await page.getByRole("link", { name: "Paper" }).count(), 1);
      const result = await page.evaluate(async (sample) => {
        const { document, fixture, getSelection, requestAnimationFrame, DataTransfer, Event } = globalThis;
        const { link, first, counts, enhanceRichParagraph, options } = fixture;
        const check = (ok, message) => { if (!ok) throw new Error(message); };
        const wait = async (condition) => {
          for (let n = 0; n < 120 && !condition(); n++) await new Promise(requestAnimationFrame);
          check(condition(), "Timed out waiting for reflow");
        };
        const root = document.querySelector("#article");
        const original = root.textContent;
        const rendered = root.innerText;
        check(original.startsWith("Read the original") && link === document.activeElement, "SSR text and focus");
        const react = fixture.start();
        await wait(() => root.dataset.kpStatus !== "loading");
        check(root.dataset.kpStatus === "enhanced", root.dataset.kpMessage);
        check(link === document.activeElement && link === root.querySelector("a") && first === link.firstChild, "Hydration identity");
        check(root.querySelectorAll("a").length === 1 && new Set(Array.from(link.getClientRects(), (rect) => Math.round(rect.top))).size >= 3, "One multiline link");
        check(document.querySelector("#opaque").dataset.kpReason === "unsupported-content" &&
          !document.querySelector("#opaque span"), "Opaque component");
        await wait(() => document.querySelector("#missing").dataset.kpStatus === "native");
        check(document.querySelector("#missing").dataset.kpReason === "font-unavailable" &&
          document.querySelector("#missing").innerText === "Still readable", "Failed font");
        const selection = getSelection();
        selection.selectAllChildren(root);
        const selected = selection.toString();
        const copy = () => {
          const data = new DataTransfer();
          const event = new Event("copy", { bubbles: true, cancelable: true });
          Object.defineProperty(event, "clipboardData", { value: data });
          root.dispatchEvent(event);
          return [data.getData("text/plain"), data.getData("text/html")];
        };
        const [plain, rich] = copy();
        check(plain === rendered && selected === rendered, "Continuous text " + JSON.stringify({ plain, selected, rendered }));
        check(!/data-kp|__kp|word-spacing/.test(rich) && rich.includes("<em>real emphasis</em>") && rich.includes('href="#read"'), rich);
        for (const width of [400, 220, 500, 295]) {
          const units = root.querySelectorAll("[data-kp-unit]");
          const last = () => units[units.length - 1].dataset.kpLineIndex;
          const before = last();
          root.style.width = width + "px";
          await wait(() => last() !== before || root.dataset.kpStatus === "native");
          check(root.dataset.kpStatus === "enhanced", width + " " + root.dataset.kpMessage);
          check(root.textContent === original && root.innerText === rendered && selection.toString() === selected, "Text at " + width);
          check(first === link.firstChild && link === root.querySelector("a"), "Reflow identity");
        }
        selection.selectAllChildren(first);
        check(copy()[1].includes('href="#read"'), "Partial link copied as HTML");
        selection.removeAllRanges();
        link.focus();
        root.style.width = "2px";
        await wait(() => root.dataset.kpReason === "overfull");
        check(!root.querySelector("[data-kp-line-index]"), "Clear all styles on failure");
        root.style.width = "380px";
        await wait(() => root.dataset.kpStatus === "enhanced");
        check(document.activeElement === link, "Keyboard focus after fallback and reflow");
        if (typeof globalThis.find === "function") {
          check(globalThis.find("description of what happens when a link breaks", false, false, true), "Find across breaks");
        }
        link.click();
        check(counts.click === 1 && counts.direct === 1 && counts.ref === 1 && counts.detach === 0, JSON.stringify(counts));
        react.unmount();
        check(counts.detach === 1, "React cleanup");

        const p = document.createElement("p");
        document.body.append(p);
        p.style.display = "none";
        p.innerHTML = "Initially hidden <strong>paragraph</strong>.";
        const hidden = enhanceRichParagraph(p, options);
        await hidden.ready;
        check(hidden.reason?.code === "no-width", "Hidden at mount");
        p.style.display = "block";
        await wait(() => hidden.status === "enhanced");
        p.querySelector("strong").style.fontFamily = "Mono";
        p.querySelector("strong").style.fontWeight = "400";
        await hidden.refresh();
        check(hidden.status === "enhanced", "Load a newly used face on theme change");
        hidden.destroy();
        const cancelled = enhanceRichParagraph(p, options);
        cancelled.destroy();
        await cancelled.ready;
        check(cancelled.status === "destroyed" && !p.querySelector("[data-kp-unit]"), "Cancelled startup");
        const cases = [
          ["abc&shy;def", 56, "soft-hyphen"], ["hello<wbr>world", 56, "wbr"],
          ["first<br>second", 100, "hard"], ["<a>hello</a> <b>world</b>", 56, "space"],
          ["A<strong>bold</strong>word and an <em>italic</em> part.", 225, "space"],
          ["A <span>  short </span> test.", 295, "end"],
          ["<span style='font-family:Mono'>one two three four five six</span>", 175, "space"],
          ["<span style='white-space:nowrap'>two words</span>", 30, "overfull"],
          ["<span style='font-family:Unknown'>no font</span>", 295, "font-unavailable"],
          ["<span style='padding:1px'>inline edge</span>", 295, "unsupported-style"],
          ["<button>interactive</button>", 295, "unsupported-content"],
          ["mixed العربية", 295, "unsupported-content"], ["emoji 😀", 295, "missing-glyph"],
        ];
        for (const [source, width, expected] of cases) {
          p.innerHTML = source;
          const firstNode = p.firstChild;
          const html = p.innerHTML;
          p.style.width = width + "px";
          const controller = enhanceRichParagraph(p, options);
          await controller.ready;
          const actual = controller.reason?.code ?? controller.layout?.lines[0].breakKind;
          check(actual === expected, source + " got " + actual + " " + controller.reason?.message);
          controller.destroy();
          check(p.innerHTML === html && firstNode === p.firstChild, "Restored " + source);
        }
        p.innerHTML = 'A <a href="#read">real link to a paper</a> inside some text.';
        const anchor = p.querySelector("a");
        const controller = enhanceRichParagraph(p, options);
        await controller.ready;
        check(controller.status === "enhanced" && anchor === p.querySelector("a"), "Authored DOM identity");
        p.querySelector("span").textContent = "Edited ";
        await wait(() => controller.status === "native");
        controller.destroy();
        check(p.innerText.startsWith("Edited ") && anchor === p.querySelector("a"), "Retain author edits");
        // An external rule that changes the painted metrics must cause a
        // whole-paragraph fallback without changing the authored element.
        p.textContent = "A line with normal spacing";
        const css = document.createElement("style");
        css.textContent = "[data-kp-unit] { letter-spacing: 4px !important }";
        document.head.append(css);
        const mismatch = enhanceRichParagraph(p, options);
        await mismatch.ready;
        check(mismatch.reason?.code === "geometry" && !p.querySelector("[data-kp-line-index]"), "Geometry fallback");
        css.remove();
        await mismatch.refresh();
        check(mismatch.status === "enhanced", "Recover after a style change");
        mismatch.destroy();

        // Firefox used to move the emphasis to a new line after 300 -> 400.
        p.style.font = "17px/26px Body";
        p.innerHTML = sample;
        p.querySelector("code").style.cssText = "font: 0.78em Mono; white-space:nowrap";
        const demo = enhanceRichParagraph(p, {
          ...options, similarityDemerits: 0,
          fonts: [...options.fonts, { family: "Unused", source: "/missing.ttf" }],
        });
        await demo.ready;
        for (const width of [400, 252, 520, 300, 400]) {
          p.style.width = width + "px";
          await demo.refresh();
          check(demo.status === "enhanced", width + "px resize " + demo.reason?.message);
        }
        demo.destroy();
        return cases.length;
      }, COMPARISON_CASES.find((sample) => sample.id === "inline").html);
      assert.deepEqual(errors, []);
      console.log(engine.name(), "rich SSR, hydration, selection, clipboard, reflow, interactions and", result, "HTML cases passed");
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
