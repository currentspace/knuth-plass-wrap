// Re-measure each chosen line as a single run at the final axis coordinates.
// This exercises the packaged API and complements the independent DOM tests.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { initNode } from "knuth-plass-wrap/node";
import {
  layoutParagraph, layoutParagraphWithFont, registerLayoutFont, unregisterLayoutFont,
  measureWord, SPACE_SHRINK_RATIO,
} from "knuth-plass-wrap/core";
import { COMPARISON_CASES, COMPARISON_FONTS } from "../src/demo/comparison-data.ts";

await initNode(undefined, { hyphenationLangs: ["en"] });
const stats = { layouts: 0, lines: 0, compressed: 0, unbreakable: 0 };
for (const file of readdirSync("fonts").filter((name) => name.endsWith(".ttf"))) {
  const bytes = readFileSync("fonts/" + file);
  const handle = registerLayoutFont(bytes);
  try {
    for (const sample of COMPARISON_CASES) {
      const { text, recommendedWidth } = sample;
      const { size } = COMPARISON_FONTS.find((font) => font.id === sample.recommendedFont);
      for (const width of [recommendedWidth, 220, 280, 320, 390, 480, 600]) {
        for (const hyphenate of [true, false]) {
          for (const variable of [false, true]) {
            const lines = layoutParagraphWithFont(handle, {
              text, fontSize: size, lineWidth: width, hyphenate, lang: "en",
              hz: variable ? { min: 98, max: 102 } : undefined,
              similarityDemerits: variable ? 2000 : 0,
            });
            stats.layouts++;
            let offset = 0;
            for (const line of lines) {
              stats.lines++;
              assert.equal(line.sourceStart, offset);
              const source = text.slice(line.sourceStart, line.sourceEnd).trim();
              assert.equal(line.text, source + (line.breakKind === "hyphen" ? "-" : ""));
              offset = line.sourceEnd;
              assert.equal(line.widths.length, line.segments.length);
              assert.ok(line.wdth >= 98 && line.wdth <= 102);
              assert.ok(!line.missingGlyphs);
              const natural = measureWord(bytes, size, line.text, true, 400, size, 0, line.wdth);
              assert.ok(Math.abs(natural - line.naturalWidth) < 1e-6);
              const adjustment = line.wordSpacing;
              assert.ok(adjustment >= -SPACE_SHRINK_RATIO * line.spaceWidth && adjustment <= 0);
              if (adjustment < 0) stats.compressed++;
              const overflow = natural + adjustment * (line.text.split(" ").length - 1) - width;
              assert.equal(line.overfull, overflow > 0.1);
              if (line.overfull) {
                assert.ok(!hyphenate && line.words.length === 1 && natural > width,
                  `${file} at ${width}px overflows by ${overflow}px on ${line.text}`);
                stats.unbreakable++;
              }
            }
            assert.equal(offset, text.length);
            assert.ok(lines.at(-1).last);
          }
        }
      }
    }
  } finally {
    unregisterLayoutFont(handle);
  }
}
console.log(stats);

// Do not impose a machine-specific timing threshold. Alternate the order
// and vary the measure so a whole-paragraph cache cannot skew one path.
for (const sample of [COMPARISON_CASES[0], COMPARISON_CASES[3]]) {
  const font = COMPARISON_FONTS.find((f) => f.id === sample.recommendedFont);
  const bytes = readFileSync("fonts/" + font.fileLabel);
  const handle = registerLayoutFont(bytes);
  try {
    const timings = [[], []];
    for (let i = 0; i < 120; i++) {
      const options = {
        text: sample.text, fontSize: font.size, fontWeight: font.weight, hyphenate: true,
        hz: font.hzRange, lineWidth: sample.recommendedWidth + i % 10,
      };
      const results = [];
      for (const path of [i % 2, 1 - i % 2]) {
        const start = performance.now();
        results[path] = path ? layoutParagraphWithFont(handle, options) : layoutParagraph(bytes, options);
        if (i >= 20) timings[path].push(performance.now() - start);
      }
      assert.deepEqual(results[0], results[1]);
    }
    const [raw, registered] = timings.map((times) => times.sort((a, b) => a - b)[49].toFixed(3));
    console.log(`${font.label} median, direct ${raw} ms, registered ${registered} ms`);
  } finally {
    unregisterLayoutFont(handle);
  }
}
