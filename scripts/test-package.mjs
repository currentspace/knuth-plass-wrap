// Exercise the public exports after bundling. Source imports and explicit
// paths in test-ssr.ts cannot detect a misplaced WASM binary or broken chunk.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { compress } from "woff2-encoder";

const require = createRequire(import.meta.url);
const notices = readFileSync("dist/wasm/THIRD_PARTY_NOTICES.txt", "utf8");
assert.equal(notices, readFileSync("public/THIRD_PARTY_NOTICES.txt", "utf8"));
for (const path of ["harfrust-lite/LICENSE", "harfrust-lite/LICENSE-UNICODE", "hypher-dynamic/LICENSE-MIT", "hypher-dynamic/NOTICE"]) {
  assert.ok(notices.includes(readFileSync("crates/" + path, "utf8").trimEnd()), "Missing " + path);
}
assert.deepEqual(readFileSync("dist/wasm/hyphenation/fi.bin"), readFileSync("crates/hypher-dynamic/tries/fi.bin"));
const font = readFileSync(new URL("../wasm/tests/fixtures/DMMono-Regular.ttf", import.meta.url));
const woff2 = Uint8Array.from(await compress(font)).buffer;
const options = {
  text: "Extraordinary accomplishments require considerable perseverance.",
  fontSize: 16,
  lineWidth: 140,
  hyphenate: true,
  lang: "en",
};

for (const [format, load] of [
  ["ESM", (name) => import(name)],
  ["CommonJS", require],
]) {
  const { initNode } = await load("knuth-plass-wrap/node");
  const core = await load("knuth-plass-wrap/core");
  const root = await load("knuth-plass-wrap");
  // The two entry points share one wasm-bindgen module in this process.
  if (format === "ESM") {
    await assert.rejects(core.init(new Uint8Array(2)));
    assert.equal(core.isReady(), false);
  }
  await Promise.all([
    initNode(undefined, { hyphenationLangs: ["en", "de", "fi"] }),
    initNode(undefined, { hyphenationLangs: ["EN_us", "fi-FI", "nb-NO", "nn"] }),
  ]);
  assert.ok(root.isReady());
  const { KnuthPlassWrap } = await load("knuth-plass-wrap/react");
  const markup = renderToString(createElement(KnuthPlassWrap, { ...options, fontData: font }));
  assert.match(markup, /data-kp-status="enhanced"/, "Preloaded server layout is synchronous");
  assert.ok(core.hasHyphenationData("de"));
  assert.ok(core.hasHyphenationData("no"));
  const norwegian = (lang) => root.layoutParagraph(font, { ...options, text: "arbeidsplassen", lang, lineWidth: 58 });
  assert.ok(norwegian("no").some((line) => line.breakKind === "hyphen"));
  for (const tag of ["nb-NO", "NN_no"]) assert.deepEqual(norwegian(tag), norwegian("no"));
  const finnish = root.layoutParagraph(font, {
    ...options, text: "äänioikeus", lang: "fi-FI", lineWidth: 58,
  });
  assert.deepEqual(finnish.map((line) => line.text), ["ääni-", "oikeus"]);
  const short = root.layoutParagraph(font, { ...options, text: "kahvi", lang: "fi-FI", lineWidth: 39 });
  assert.deepEqual(short.map((line) => line.text), ["kah-", "vi"]);
  const quoted = root.layoutParagraph(font, { ...options, text: "“äänioikeus”", lang: "fi", lineWidth: 68 });
  assert.deepEqual(quoted.map((line) => line.text), ["“ääni-", "oikeus”"]);
  const decomposed = "“äänioikeus”".normalize("NFD");
  const original = root.layoutParagraph(font, { ...options, text: decomposed, lang: "fi", lineWidth: 68 });
  assert.deepEqual(original.map((line) => line.text), quoted.map((line) => line.text.normalize("NFD")));
  assert.deepEqual(original.map((line) => [line.sourceStart, line.sourceEnd]), [[0, 7], [7, 14]]);
  // Independent HarfBuzz 15.2 reference. The generic shaper reports 34.16 px
  // here, even though every character exists in the font.
  const noto = readFileSync("fonts/NotoSans[wdth,wght].ttf");
  const hindi = { text: "हिन्दी", fontSize: 16, lang: "hi", lineWidth: 31 };
  const devanagari = core.registerLayoutFont(noto);
  try {
    assert.ok(Math.abs(core.measureWord(noto, 16, hindi.text) - 30.224) < 1e-6);
    const [plain] = core.layoutParagraphWithFont(devanagari, hindi);
    const [styled] = core.layoutRuns([{ ...hindi, id: "hi", font: devanagari }], hindi).lines;
    for (const line of [plain, styled]) {
      assert.ok(!line.missingGlyphs && !line.overfull);
      assert.ok(Math.abs(line.naturalWidth - 30.224) < 1e-6);
    }
    // The final whole-line check used to apply the first script to every word.
    for (const text of ["ABC हिन्दी", "हिन्दी ABC", "ABCहिन्दी"]) {
      const input = { ...hindi, text, lineWidth: 1000 };
      const expected = core.measureWord(noto, 16, "ABC") + 30.224 +
        (text.includes(" ") ? core.measureWord(noto, 16, " ") : 0);
      const [line] = core.layoutParagraphWithFont(devanagari, input);
      const [rich] = core.layoutRuns([{ ...input, id: "mixed", font: devanagari }], input).lines;
      for (const sample of [line, rich]) assert.ok(Math.abs(sample.naturalWidth - expected) < 1e-6, text);
    }
  } finally {
    core.unregisterLayoutFont(devanagari);
  }
  const lines = root.layoutParagraph(font, options);
  assert.ok(lines.length > 1 && lines.at(-1).last);
  assert.ok(lines.some((line) => line.text.endsWith("-")));
  const decoded = await core.ensureRawFont(woff2);
  assert.deepEqual(core.layoutParagraph(decoded, options), lines);
  assert.deepEqual(core.layoutParagraph(font, { ...options, lang: "en-US" }), lines);
  const layout = (text, lineWidth = 80) =>
    core.layoutParagraph(font, { text, lineWidth, fontSize: 16 });
  const source = "😀 Two  words\r\nNext\n\nLast";
  const hard = layout(source, 66);
  assert.deepEqual(hard.map((l) => l.breakKind), ["space", "hard", "hard", "hard", "end"]);
  assert.deepEqual(hard.map((l) => source.slice(l.sourceStart, l.sourceEnd)),
    ["😀 Two  ", "words\r\n", "Next\n", "\n", "Last"]);
  assert.ok(hard[0].missingGlyphs);
  assert.equal(layout("abc\u00addef")[0].text, "abcdef");
  const soft = layout("abc\u00addef", 40);
  assert.equal(soft[0].text, "abc-");
  assert.equal(soft[0].breakKind, "soft-hyphen");
  assert.equal(soft[1].sourceStart, 4);
  assert.equal(layout("a\t  b   c")[0].text, "a b c");
  assert.equal(layout("one\u00a0two three")[0].text, "one\u00a0two");
  assert.ok(layout("oversized", 35)[0].overfull);
  assert.deepEqual(layout("test", 0), []);
  const handle = core.registerLayoutFont(font);
  try {
    assert.deepEqual(root.layoutParagraphWithFont(handle, options), lines);
    const [fi] = core.layoutRuns([{ ...options, text: decomposed, id: "fi", font: handle, lang: "fi-FI" }],
      { lineWidth: 68, hyphenate: true }).breaks;
    assert.equal(fi.kind, "hyphen");
    assert.equal(fi.utf16Offset, 7);
    const run = { font: handle, fontSize: 16 };
    const runs = [
      { ...run, id: "intro", text: "Read  " },
      { ...run, id: "link", text: "the original paper" },
      { id: "br", break: "hard" },
      { ...run, id: "code", text: "two words", nowrap: true },
    ];
    const rich = core.layoutRuns(runs, { lineWidth: 130 });
    assert.ok(rich.lines.length >= 3);
    assert.ok(rich.lines.some((line) => line.breakKind === "hard"));
    assert.equal(new Set(rich.fragments.filter((part) => part.runId === "code")
      .map((part) => part.lineIndex)).size, 1);
    for (const source of runs.filter((item) => item.text)) {
      const parts = rich.fragments.filter((part) => part.runId === source.id);
      assert.equal(parts.map((p) => source.text.slice(p.utf16Start, p.utf16End)).join(""), source.text);
    }
    const soft = core.layoutRuns([{ ...run, id: "a", text: "abc\u00addef" }], { lineWidth: 42 });
    assert.equal(soft.lines[0].breakKind, "soft-hyphen");
    const word = { ...run, id: "dictionary", text: "extraordinary accomplishments", lang: "en-US" };
    const automatic = core.layoutRuns([word], { lineWidth: 90, hyphenate: true, tracking: 0.02, lastLineMinWidth: 0.33 });
    assert.ok(automatic.breaks.some((b) => b.kind === "hyphen" && b.syntheticHyphen));
    assert.ok(automatic.lines.every((l) => Math.abs(l.tracking) <= 0.02));
    assert.equal(automatic.fragments.map((f) => word.text.slice(f.utf16Start, f.utf16End)).join(""), word.text);
    assert.equal(core.layoutRuns([{ ...word, hyphenate: false }], { lineWidth: 90, hyphenate: true }).fragments.length, 2);
    assert.equal(core.layoutRuns([{ ...word, text: "ex\u00adtraordinary" }], { lineWidth: 90, hyphenate: true }).fragments.length, 2);
    const splitWord = [{ ...word, text: "inter" }, { ...word, id: "tail", text: "nationalization" }];
    const auto = { lineWidth: 90, hyphenate: true };
    const joined = core.layoutRuns([{ ...word, text: "internationalization" }], auto);
    const divided = core.layoutRuns(splitWord, auto);
    assert.ok(joined.breaks.some((b) => b.syntheticHyphen));
    assert.deepEqual(divided.breaks.map((b) => b.utf16Offset + (b.runId === "tail" ? 5 : 0)),
      joined.breaks.map((b) => b.utf16Offset), "Apply the dictionary to the whole word across markup");
    for (const override of [{ lang: "de" }, { nowrap: true }, { hyphenate: false }]) {
      assert.equal(core.layoutRuns([{ ...splitWord[0], ...override }, splitWord[1]], auto).fragments.length, 2);
    }
    for (const cut of [1, 3, 4]) {
      const parts = ["kahvi".slice(0, cut), "kahvi".slice(cut)]
        .map((text, i) => ({ ...run, text, lang: "fi", id: String(i) }));
      const split = core.layoutRuns(parts, { lineWidth: 39, hyphenate: true });
      assert.deepEqual(split.breaks[0], { kind: "hyphen", runId: cut < 3 ? "1" : "0",
        utf16Offset: cut < 3 ? 3 - cut : 3, syntheticHyphen: true });
    }
    const edges = core.layoutRuns([{ ...run, id: "edge", text: "code", inlineStart: 5, inlineEnd: 3 }], { lineWidth: 100 });
    assert.equal(edges.lines[0].naturalWidth, core.measureWord(font, 16, "code") + 8);
    for (const invalid of [{ opticalMargin: 1.1 }, { hz: { min: 101, max: 95 } }, { tracking: 0.1 }, { lastLineMinWidth: -1 }, { spacing: { pull: 2 } }, { spacing: { shrink: NaN } }]) {
      assert.throws(() => core.layoutRuns([word], { lineWidth: 90, ...invalid }), RangeError);
    }
    const wbr = core.layoutRuns([
      { ...run, id: "before", text: "hello" }, { id: "hint", break: "wbr" },
      { ...run, id: "after", text: "world" },
    ], { lineWidth: 55 });
    assert.deepEqual(wbr.lines.map((l) => l.breakKind), ["wbr", "end"]);
    const unicode = core.layoutRuns([{ ...run, id: "unicode", text: "😀  a\u00a0b" }], { lineWidth: 200 });
    assert.deepEqual(unicode.fragments.map((part) => [part.utf16Start, part.utf16End]), [[0, 4], [4, 7]]);
    assert.ok(unicode.lines[0].missingGlyphs);
    const quote = [{ ...run, id: "quote", text: '"Good." more words' }];
    const normal = core.layoutRuns(quote, { lineWidth: 60 });
    const hanging = core.layoutRuns(quote, { lineWidth: 60, opticalMargin: true });
    assert.ok(normal.lines[0].overfull);
    assert.ok(!hanging.lines[0].overfull && hanging.lines[0].opticalStart > 0 && hanging.lines[0].opticalEnd > 0);
    assert.equal(hanging.lines.at(-1).opticalEnd, 0);
    const flex = readFileSync("fonts/RobotoFlex-VariableFont.ttf");
    const mixed = core.registerLayoutFont(flex);
    try {
      const kerned = { fontSize: 17, text: "AVATAR To office", fontWeight: 550, lineWidth: 300 };
      const web = core.layoutParagraphWithFont(mixed, kerned);
      const tex = core.layoutParagraphWithFont(mixed, { ...kerned, profile: "tex" });
      assert.notEqual(web[0].naturalWidth, tex[0].naturalWidth);
      assert.deepEqual(core.layoutParagraphWithFont(mixed, kerned), web);
      assert.deepEqual(core.layoutParagraph(flex, { ...kerned, profile: "tex" }), tex);
      const whole = core.measureWord(flex, 17, kerned.text, true, 550);
      const rich = core.layoutRuns([{ ...kerned, id: "flex", font: mixed }], kerned);
      assert.ok(Math.abs(whole - rich.lines[0].naturalWidth) < 1e-6, "Include kerning on both sides of spaces");
      assert.ok(Math.abs(whole * 2048 / 17 - Math.round(whole * 2048 / 17)) > 0.01,
        "Preserve fractional font units for variable fonts");
      // Alternate widths on the same registered font. No resize may reuse
      // measured advances from a different base width.
      for (const fontStretch of [75, 125, 100, 75]) {
        const params = { ...kerned, fontStretch };
        const [line] = core.layoutParagraphWithFont(mixed, params);
        assert.deepEqual(core.layoutParagraph(flex, params), [line]);
        assert.equal(line.wdth, fontStretch);
        const ref = core.measureWord(flex, 17, params.text, true, 550, 17, 0, fontStretch);
        assert.equal(line.naturalWidth, ref);
        const result = core.layoutRuns([{ ...params, font: mixed, id: "axis" }], params);
        assert.ok(Math.abs(result.lines[0].naturalWidth - ref) < 1e-6);
      }
      const narrow = core.layoutParagraphWithFont(mixed, {
        ...kerned, text: kerned.text.repeat(5), fontStretch: 75, lineWidth: 180, hz: { min: 70, max: 80 },
      });
      assert.ok(narrow.every((line) => line.wdth >= 70 && line.wdth <= 80));
      assert.ok(narrow.some((line) => line.wdth !== 75));
      assert.equal(core.layoutParagraphWithFont(mixed, { ...kerned, fontStretch: 300 })[0].wdth, 151);
      const samples = [
        { ...run, id: "head", font: mixed, text: "A paragraph with a " },
        { ...run, id: "fixed", text: "code " },
        { ...run, id: "rest", font: mixed, text: "sample and enough words to need several lines of justified prose." },
      ];
      const stretches = [];
      for (const lineWidth of [146, 180, 220, 260]) {
        const fit = core.layoutRuns(samples, { lineWidth, hz: { min: 96, max: 104 } });
        for (const f of fit.fragments) {
          assert.ok(f.fontStretch >= 96 && f.fontStretch <= 104);
          if (f.runId === "fixed") assert.equal(f.fontStretch, 100);
          stretches.push(f.fontStretch);
        }
        for (const line of fit.lines) {
          assert.ok(!line.overfull && line.naturalWidth + line.adjustment <= lineWidth + 0.1);
        }
      }
      assert.ok(stretches.some((w) => w < 100) && stretches.some((w) => w > 100));
    } finally {
      core.unregisterLayoutFont(mixed);
    }
    const cjk = { ...run, id: "cjk", text: "𠀀文「日本語」本文" };
    const parts = core.layoutRuns([cjk], { lineWidth: 40 }).fragments;
    assert.deepEqual(parts.map((f) => cjk.text.slice(f.utf16Start, f.utf16End)), ["𠀀", "文", "「日", "本", "語」", "本", "文"]);
    assert.equal(core.layoutRuns([{ ...cjk, nowrap: true }], { lineWidth: 40 }).fragments.length, 1);
    const garamond = readFileSync("fonts/EBGaramond[wght].ttf");
    const ligatures = core.registerLayoutFont(garamond);
    try {
      const base = { font: ligatures, fontSize: 25 };
      const expected = core.measureWord(garamond, 25, "office");
      for (const policy of [{ nowrap: true }, { hyphenate: true }]) {
        const test = core.layoutRuns([{ ...base, id: "first", text: "of" },
          { ...base, ...policy, id: "second", text: "fice" }], { lineWidth: 52 });
        assert.ok(!test.lines[0].overfull);
        assert.equal(test.lines[0].naturalWidth, expected);
      }
    } finally {
      core.unregisterLayoutFont(ligatures);
    }
    const variable = readFileSync("fonts/SourceSans3[wght].ttf");
    const body = core.registerLayoutFont(variable);
    try {
      const result = core.layoutRuns([
        { ...run, id: "before", font: body, text: "of" },
        { ...run, id: "inside", font: body, text: "fice A" },
        { ...run, id: "after", font: body, text: "V " },
        { ...run, id: "mono", text: "code" },
      ], { lineWidth: 300 });
      const expected = core.measureWord(variable, 16, "office AV ") + core.measureWord(font, 16, "code");
      assert.ok(Math.abs(result.lines[0].naturalWidth - expected) < 1e-6);
      assert.equal(result.lines.length, 1);
    } finally {
      core.unregisterLayoutFont(body);
    }
    assert.throws(() => core.layoutRuns([runs[0], runs[0]], { lineWidth: 200 }), /duplicate/i);
  } finally {
    assert.ok(core.unregisterLayoutFont(handle));
  }
  console.log(`${format} package exports and default asset paths passed`);
}

// Loading a dictionary is module-wide, independent of font registration.
// An explicit install takes precedence over a slower request for the same tag.
{
  const { initNode } = await import("knuth-plass-wrap/node");
  const core = await import("knuth-plass-wrap/core");
  const original = globalThis.fetch;
  const finnish = readFileSync("dist/wasm/hyphenation/fi.bin");
  const english = readFileSync("dist/wasm/hyphenation/en.bin");
  const requests = [];
  const delayed = Promise.withResolvers();
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    if (url === "/custom/fi-FI.bin") return delayed.promise;
    if (url === "/broken/fr.bin") return new Response(english.subarray(0, 20));
    return new Response(english);
  };
  try {
    await Promise.all([
      core.loadHyphenationLangs(["en-GB", "EN_us", "de-DE"]),
      initNode("already-initialized.wasm", { hyphenationLangs: ["EN_us", "fi-FI", "fi"] }),
    ]);
    assert.deepEqual(requests, []);
    await Promise.all([core.loadHyphenationLangs(["es", "es-AR"]), core.loadHyphenationLangs(["ES_mx"])]);
    assert.equal(requests.length, 1);
    assert.ok(requests[0].endsWith("/hyphenation/es.bin"));
    await assert.rejects(core.loadHyphenationLangs(["fr"], { baseUrl: "/broken" }), /Invalid hyphenation trie/);
    assert.equal(core.hasHyphenationData("fr"), false);
    await core.loadHyphenationLangs(["fr"], { baseUrl: "/retry" });
    assert.ok(core.hasHyphenationData("FR"));
    const slow = core.loadHyphenationLangs(["fi-FI"], { baseUrl: "/custom/" });
    await assert.rejects(core.loadHyphenationLangs(["fi-FI"], { baseUrl: "/other" }), /Conflicting/);
    core.loadHyphenationData("fi_FI", finnish);
    delayed.resolve(new Response(english));
    await slow;
    assert.equal(core.hasHyphenationData("FI-fi"), true);
    assert.throws(() => core.loadHyphenationData("fi-FI", new Uint8Array()), /Invalid hyphenation trie/);
    const words = { ...options, text: "kahvi", lineWidth: 39 };
    const lines = (lang) => core.layoutParagraph(font, { ...words, lang }).map((line) => line.text);
    assert.deepEqual(lines("FI-fi"), ["kah-", "vi"]);
    core.loadHyphenationData("fi-FI", english);
    assert.deepEqual(lines("fi_FI"), ["kahvi"], "Exact override must take effect on the next layout");
    assert.deepEqual(lines("fi"), ["kah-", "vi"]);
    await assert.rejects(core.loadHyphenationLangs(["xx-ZZ"]), /No bundled/);
    assert.equal(requests.length, 4);
  } finally {
    globalThis.fetch = original;
  }
  // Exercise the actual distributed bytes, including all of the larger tries.
  for (const file of readdirSync("dist/wasm/hyphenation").filter((name) => name.endsWith(".bin"))) {
    core.loadHyphenationData(file.slice(0, -4), readFileSync("dist/wasm/hyphenation/" + file));
  }
  console.log("Dictionary deduplication, validation, retry and explicit overrides passed");
}
