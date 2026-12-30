import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initNode } from "knuth-plass-wrap/node";
import { layoutParagraphWithFont, layoutRuns, registerLayoutFont, unregisterLayoutFont } from "knuth-plass-wrap/core";
import { sampleRuns, sampleLines, compareLines } from "../src/demo/tex-sample.ts";

const sweep = process.argv.includes("--sweep");
// Test widths between the recorded samples against a new TeX run, with
// no writes to the reference file. Report differences for investigation.
const widths = Array.from({ length: 279 }, (_, i) => 241 + i).filter((width) => width % 20);
const { engine, fixtures } = sweep ? (await import("./reference-tex.mjs")).generateReference(widths) : JSON.parse(readFileSync(new URL("../src/demo/tex-reference.json", import.meta.url), "utf8"));
await initNode(undefined, { hyphenationLangs: ["en"] });
console.log(engine);
assert.equal(fixtures.length, 6);
const failures = [];
for (const sample of fixtures) {
  const { file, label, columns } = sample;
  assert.equal(columns.length, sweep ? widths.length : 15);
  const fonts = new Map();
  let matched = 0, shared = 0, expected = 0, found = 0;
  const errors = [];
  let plainExact = 0, plainError = 0;
  try {
    for (const name of new Set([file, ...sample.spans.map((span) => span.file).filter(Boolean)])) {
      fonts.set(name, registerLayoutFont(readFileSync(new URL("../public/fonts/" + name, import.meta.url))));
    }
    const runs = sampleRuns(sample, fonts);
    const plainFont = fonts.get(file);
    for (const { width, lines } of columns) {
      const result = layoutRuns(runs, { lineWidth: width, profile: "tex", hyphenate: sample.auto });
      const actual = sampleLines(result);
      if (!sample.spans.length) {
        const plain = layoutParagraphWithFont(plainFont, {
          lineWidth: width, text: sample.source, fontSize: sample.size, profile: "tex", hyphenate: sample.auto,
        });
        const plainScore = compareLines(plain.map((l) => [l.sourceEnd, l.naturalWidth]), lines);
        if (plainScore.exact) plainExact++;
        else if (process.argv.includes("--details")) console.log(label, width, "plain", plain.map((l) => l.sourceEnd).join(","));
        plainError = Math.max(plainError, ...plainScore.errors);
        assert.ok(!plain.some((l) => l.overfull || l.missingGlyphs));
        assert.equal(plain.map((line) => sample.source.slice(line.sourceStart, line.sourceEnd)).join(""), sample.source);
      }
      const comparison = compareLines(actual, lines);
      shared += comparison.matched;
      expected += lines.length - 1;
      found += actual.length - 1;
      errors.push(...comparison.errors);
      if (comparison.exact) matched++;
      else if (process.argv.includes("--details")) {
        const breaks = (rows) => rows.map(([end]) => end).join(",");
        console.log(width, "TeX", breaks(lines), "KP", breaks(actual));
      }
      assert.ok(!result.lines.some((l) => l.overfull || l.missingGlyphs));
    }
  } finally {
    for (const font of fonts.values()) unregisterLayoutFont(font);
  }
  const worst = Math.max(...errors);
  const mean = errors.reduce((total, error) => total + error, 0) / errors.length;
  console.log(label, matched + "/" + columns.length, "exact paragraphs,", shared + "/" + expected,
    "TeX breaks shared (" + found + " KP),", errors.length, "same-range lines, natural width error (px) mean",
    mean.toFixed(4), "max", worst.toFixed(4));
  if (!sample.spans.length) {
    console.log("  Plain text", plainExact + "/" + columns.length, "exact, max advance error (px)", plainError.toFixed(4));
    // Plain text shapes the final line as a whole, including a literal
    // hyphen. The run API handles TeX discretionaries independently.
    if (plainExact !== columns.length || plainError > 0.5) failures.push(label + " plain");
  }
  if (matched !== columns.length || errors.length !== expected + columns.length || worst > 0.01) {
    failures.push(label);
  }
}

assert.deepEqual(failures, [], "LuaLaTeX reference regression. Add --details for offsets.");
