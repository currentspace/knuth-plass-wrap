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
    const wbr = core.layoutRuns([
      { ...run, id: "before", text: "hello" }, { id: "hint", break: "wbr" },
      { ...run, id: "after", text: "world" },
    ], { lineWidth: 55 });
    assert.deepEqual(wbr.lines.map((l) => l.breakKind), ["wbr", "end"]);
    const unicode = core.layoutRuns([{ ...run, id: "unicode", text: "😀  a\u00a0b" }], { lineWidth: 200 });
    assert.deepEqual(unicode.fragments.map((part) => [part.utf16Start, part.utf16End]), [[0, 4], [4, 7]]);
    assert.ok(unicode.lines[0].missingGlyphs);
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
