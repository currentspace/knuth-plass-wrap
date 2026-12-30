// Exercise the public exports after bundling. Source imports and explicit
// paths in test-ssr.ts cannot detect a misplaced WASM binary or broken chunk.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compress } from "woff2-encoder";

const require = createRequire(import.meta.url);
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
  await initNode(undefined, { hyphenationLangs: ["en", "de"] });
  assert.ok(root.isReady());
  assert.ok(core.hasHyphenationData("de"));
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
    assert.equal(core.layoutRuns([{ ...word, text: "inter" }, { ...word, id: "tail", text: "nationalization" }],
      { lineWidth: 90, hyphenate: true }).fragments.length, 2);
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
    const mixed = core.registerLayoutFont(readFileSync("fonts/RobotoFlex-VariableFont.ttf"));
    try {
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
