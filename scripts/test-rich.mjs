import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, firefox, webkit } from "playwright";
import { renderToString } from "react-dom/server";
import { build, preview } from "vite";
import { COMPARISON_CASES } from "../src/demo/comparison-data.ts";
import { article } from "./rich-fixture.mjs";

const { fixtures } = JSON.parse(readFileSync("src/demo/tex-reference.json", "utf8"));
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
      for (const [name, file] of [["body", "SourceSans3[wght]"], ["mono", "DMMono-Regular"], ["flex", "RobotoFlex-VariableFont"]]) {
        await page.route("**/" + name + ".ttf", (route) =>
          route.fulfill({ contentType: "font/ttf", body: readFileSync("fonts/" + file + ".ttf") }));
      }
      for (const [i, { file }] of fixtures.entries()) {
        await page.route("**/sample-" + i + ".ttf", (route) =>
          route.fulfill({ contentType: "font/ttf", body: readFileSync("public/fonts/" + file) }));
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
        const copy = (target = root) => {
          const data = new DataTransfer();
          const event = new Event("copy", { bubbles: true, cancelable: true });
          Object.defineProperty(event, "clipboardData", { value: data });
          target.dispatchEvent(event);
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
          ["<span style='padding:1px;border:1px solid'>inline edge</span>", 295, "end"],
          ["<span style='margin:1px'>inline edge</span>", 295, "unsupported-style"],
          ["<span style='hyphens:none'>abc&shy;def</span>", 40, "overfull"],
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
          if (expected === "soft-hyphen") {
            selection.selectAllChildren(p);
            const [plain, markup] = copy(p);
            check(plain === "abc\u00addef" && !markup.includes("data-kp-"), "Preserve authored hyphens on copy");
            selection.removeAllRanges();
          }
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
        p.querySelector("code").style.padding = "0 6px";
        const web = { ...options, tracking: 0.03, lastLineMinWidth: 0.33, hyphenate: true,
          spacing: { pull: 0.7, shrink: 1 / 3 } };
        const styled = enhanceRichParagraph(p, web);
        await styled.ready;
        for (const width of [360, 240, 520, 360]) {
          p.style.width = width + "px";
          await styled.refresh();
          check(styled.status === "enhanced", "Padded code at " + width + "px " + styled.reason?.message);
        }
        styled.destroy();
        const phrase = "extraordinary accomplishments require extraordinary perseverance";
        p.innerHTML = '<a lang="en-US" href="#word">' + phrase + '</a>';
        p.style.width = "130px";
        const wordLink = p.firstChild;
        const hyphens = enhanceRichParagraph(p, web);
        await hyphens.ready;
        const mark = p.querySelector("[data-kp-auto]");
        check(hyphens.status === "enhanced" && mark, "English inside link " + hyphens.reason?.message);
        check(globalThis.getComputedStyle(mark, "::after").content.includes("-"), "Draw the selected hyphen");
        check(p.textContent === phrase && p.innerText === phrase, "Unchanged visible text");
        selection.selectAllChildren(wordLink);
        const [text, markup] = copy(p);
        check(text === phrase && markup.includes('href="#word"') && !markup.includes("data-kp-"), "Copy dictionary text");
        const firstPart = p.querySelector("[data-kp-part]");
        const lastPart = p.querySelectorAll("[data-kp-part]");
        const end = lastPart[lastPart.length - 1].firstChild;
        const selectedRange = document.createRange();
        selectedRange.setStart(firstPart.firstChild, 1);
        selectedRange.setEnd(end, end.length - 1);
        selection.removeAllRanges();
        selection.addRange(selectedRange);
        check(copy(p)[0] === phrase.slice(1, -1), "Copy across discretionary breaks");
        p.style.width = "640px";
        await hyphens.refresh();
        check(firstPart.isConnected && wordLink === p.firstChild && !p.querySelector("[data-kp-auto]"), "Stable syllables and link");
        wordLink.style.hyphens = "none";
        await hyphens.refresh();
        check(!p.querySelector("[data-kp-part]"), "CSS opt-out");
        hyphens.destroy();
        check(p.firstChild === wordLink && p.textContent === phrase && !p.querySelector("span,wbr"), "Restored text");
        p.style.width = "260px";
        const reference = enhanceRichParagraph(p, { ...options, profile: "tex", hyphenate: true });
        await reference.ready;
        check(reference.status === "enhanced" && reference.layout.lines.length > 1, "TeX profile on existing HTML");
        reference.destroy();
        const prose = '“Good typography,” said the <a href="#read">editor of this article</a>, “lets the words speak.” A <strong>well chosen</strong> typeface, a quiet margin, and a steady rhythm can change how we read.';
        const hz = { min: 96, max: 104 };
        const examples = [
          ["en", prose, { opticalMargin: true }],
          ["en", prose, { opticalMargin: true, measurement: "browser", font: "/missing.ttf", hyphenate: true }],
          ["en", prose, { font: "/flex.ttf", hz, opticalMargin: true, tracking: 0.01, hyphenate: true }],
          ["en", prose, { fonts: [{ family: "Missing, Name", source: "/missing.ttf" },
            { family: "Georgia", source: "/body.ttf" }], hz }],
          ["ja", "「読みやすい文章」では、<a>文字の間隔</a>と行の長さが重要です。段落全体を考えながら、自然な位置で改行します。"],
          ["zh", "中文排版非常有趣。我们可以在不同宽度的栏中显示这些文字，并且保留原来的链接和强调。"],
          ["ko", "한글 문장에서 단어와 문장 부호를 자연스럽게 표시합니다. 긴 문장에서는 줄 바꿈이 중요합니다."],
          ["ar", "الطباعة الجيدة تجعل قراءة <a>النصوص الطويلة</a> أكثر سهولة وتساعد القارئ على متابعة الكلمات في السطر التالي."],
          ["he", "טיפוגרפיה טובה מסייעת לקורא לעקוב אחרי המילים ומאפשרת קריאה שוטפת ונעימה לאורך זמן."],
        ];
        for (const [lang, source] of examples.filter(([lang]) => ["ja", "zh", "ko", "ar", "he"].includes(lang))) {
          examples.push([lang, source, { opticalMargin: true }]);
        }
        for (const [lang, source, settings] of examples) {
          p.style.cssText = 'font:18px/1.6 "Missing, Name", Georgia, serif;width:300px;overflow-wrap:anywhere';
          p.lang = lang;
          p.dir = lang === "ar" || lang === "he" ? "rtl" : "ltr";
          p.innerHTML = source;
          const before = p.innerHTML;
          const text = p.textContent;
          const link = p.querySelector("a");
          const test = enhanceRichParagraph(p, settings);
          await test.ready;
          const axes = new Set();
          const widths = lang === "ko" ? [265, 294, 295, 296, 320, 385, 420] : [265, 320, 385, 420];
          for (const width of widths) {
            p.style.width = width + "px";
            await test.refresh();
            const layout = test.layout;
            check(layout, lang + " " + JSON.stringify(settings) + " " + width + "px " + test.reason?.message);
            check(p.textContent === text && link === p.querySelector("a"), "Source preserved in " + lang);
            const first = p.querySelector("[data-kp-line-index]");
            if (settings?.hz) {
              check(first.style.textRendering.toLowerCase() === "geometricprecision",
                "Use fractional advances for registered fonts");
            } else {
              check(!first.style.fontFamily && !first.style.textRendering, "Keep authored font stack and rendering");
            }
            if (settings?.opticalMargin && (lang === "en" || lang === "ja")) {
              check(layout.lines[0].opticalStart > 0 && first.getBoundingClientRect().left < p.getBoundingClientRect().left, "Hanging quote");
            }
            for (const f of layout.fragments) axes.add(f.fontStretch);
            if (lang === "ja" || lang === "zh") {
              check(layout.breaks[0].kind === "unicode" && !p.querySelector("[data-kp-auto]"), "Unmarked Unicode break");
              check(layout.fragments.some((f) => f.interCharacterSpacing > 0), "Inter-character space");
              const rows = [];
              for (const node of p.querySelectorAll("[data-kp-line-index]")) {
                const i = node.dataset.kpLineIndex;
                rows[i] = (rows[i] ?? "") + node.textContent;
              }
              check(rows.every((row) => !/^[、。，」]|「$/u.test(row)), "Punctuation at a prohibited boundary");
            }
          }
          if (settings?.font && settings.measurement !== "browser") {
            check(axes.size > 1 && p.querySelector('[style*="wdth"]'), "Paint fitted variable instances");
          } else check(axes.size === 1 && axes.has(100), "Static face remains unchanged");
          selection.selectAllChildren(p);
          check(copy(p)[0] === text, "Copy " + lang);
          selection.removeAllRanges();
          test.destroy();
          check(p.style.overflowWrap === "anywhere", "Restore emergency wrapping");
          check(p.innerHTML === before && p.querySelector("a") === link, "Restore " + lang);
        }
        p.innerHTML = "שלום mixed text";
        const bidi = enhanceRichParagraph(p);
        await bidi.ready;
        check(bidi.reason?.code === "unsupported-content", "Mixed direction native fallback");
        bidi.destroy();
        return cases.length + examples.length + 1;
      }, COMPARISON_CASES.find((sample) => sample.id === "inline").html);
      const checked = await page.evaluate(async (samples) => {
        const { document, fixture } = globalThis;
        let count = 0;
        for (const [i, sample] of samples.entries()) {
          const p = document.createElement("p");
          p.lang = "en";
          p.style.font = sample.size + "px/1.55 Body";
          let start = 0;
          for (const span of sample.spans) {
            const el = document.createElement("span");
            if (span.file) el.style.fontFamily = "Mono";
            if (span.weight) el.style.fontWeight = String(span.weight);
            if (span.size) el.style.fontSize = span.size + "px";
            el.textContent = sample.source.slice(span.start, span.end);
            p.append(sample.source.slice(start, span.start), el);
            start = span.end;
          }
          p.append(sample.source.slice(start));
          document.body.append(p);
          const html = p.innerHTML;
          const controller = fixture.enhanceRichParagraph(p, {
            ...fixture.options, font: "/sample-" + i + ".ttf", profile: "tex", hyphenate: sample.auto,
          });
          await controller.ready;
          for (const { width, lines } of sample.columns) {
            p.style.width = width + "px";
            await controller.refresh();
            const label = sample.label + " at " + width + "px";
            if (!controller.layout) throw new Error(label + " " + controller.reason?.message);
            const ends = [];
            let offset = 0;
            for (const unit of p.querySelectorAll("[data-kp-line-index]")) {
              offset += unit.textContent.length;
              ends[Number(unit.dataset.kpLineIndex)] = offset;
            }
            if (p.textContent !== sample.source || ends.join() !== lines.map(([end]) => end).join()) {
              throw new Error(label + " DOM offsets " + ends.join());
            }
            count++;
          }
          controller.destroy();
          if (p.innerHTML !== html) throw new Error(sample.label + " did not restore the source");
          p.remove();
        }
        return count;
      }, fixtures);
      assert.equal(checked, 90);
      console.log(engine.name(), checked, "rendered TeX layouts and source offsets passed");
      assert.deepEqual(errors, []);
      console.log(engine.name(), "rich SSR, hydration, selection, clipboard, reflow, interactions and", result, "HTML cases passed");
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
