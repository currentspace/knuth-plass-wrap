// Optional independent check after build:package. The native HarfBuzz CLI
// and the shipped WASM each open the same font at the same coordinates.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { initNode } from "knuth-plass-wrap/node";
import { layoutParagraphWithFont, layoutRuns, registerLayoutFont, unregisterLayoutFont } from "knuth-plass-wrap/core";

const samples = [
  ["fonts/NotoSans[wdth,wght].ttf", "hi", "हिन्दी"],
  ["fonts/RobotoFlex-VariableFont.ttf", "en", "AVATAR To office", 17, 550],
  ["fonts/EBGaramond[wght].ttf", "en", "office AV", 19],
  ["fonts/Literata[opsz,wght].ttf", "en", "office AV", 18],
];
// Exercise installed faces without distributing operating-system fonts.
for (const [file, lang, text, size] of [
  ["SFArabic.ttf", "ar", "السلام عليكم"],
  ["GeezaPro.ttc", "ar", "السلام عليكم"],
  ["SFHebrew.ttf", "he", "שלום"],
  ["Kohinoor.ttc", "hi", "हिन्दी"],
  ["KohinoorBangla.ttc", "bn", "বাংলা"],
  ["ThonburiUI.ttc", "th", "ภาษาไทย"],
  ["NotoSansMyanmar.ttc", "my", "မြန်မာစာ"],
  ["AppleSDGothicNeo.ttc", "ko", "한글"], // decomposed jamo
  ["SFNS.ttf", "en", "Welcome to New York", 32],
  ["NewYork.ttf", "en", "Welcome to New York", 12],
]) {
  const path = "/System/Library/Fonts/" + file;
  if (existsSync(path)) samples.push([path, lang, text, size]);
}

const hb = (...args) => execFileSync("hb-shape", args, { encoding: "utf8" });
console.log(hb("--version").split("\n")[0]);
await initNode();
let worst = 0;
for (const [file, lang, text, fontSize = 16, fontWeight = 400] of samples) {
  const glyphs = JSON.parse(hb("--output-format=json", "--no-glyph-names", "--font-size=65536",
    "--font-ptem=" + fontSize * 72 / 96, "--language=" + lang,
    "--variations=wght=" + fontWeight + ",wdth=100,opsz=" + fontSize, file, text));
  assert.ok(glyphs.length && glyphs.every((g) => g.g !== 0), "Missing reference glyph in " + file);
  const expected = glyphs.reduce((sum, g) => sum + g.ax, 0) * fontSize / 65536;
  const font = registerLayoutFont(readFileSync(file));
  try {
    const run = { id: "sample", text, font, lang, fontSize, fontWeight };
    const options = { lineWidth: 1000 };
    const plain = layoutParagraphWithFont(font, { ...run, ...options });
    const rich = layoutRuns([run], options).lines;
    if (lang === "th" || lang === "my") {
      // Give each repetition room to fit, with no explicit spaces.
      const lines = layoutRuns([{ ...run, text: text.repeat(3) }], { lineWidth: expected + 1 }).lines;
      assert.equal(lines.length, 3, lang + " word boundaries");
      assert.ok(lines.every((line) => !line.missingGlyphs && !line.overfull));
    }
    for (const [api, lines] of [["plain", plain], ["rich", rich]]) {
      assert.equal(lines.length, 1);
      assert.ok(!lines[0].missingGlyphs && !lines[0].overfull);
      const error = Math.abs(lines[0].naturalWidth - expected);
      worst = Math.max(worst, error);
      // Allow small rounding differences between the two font implementations.
      assert.ok(error < 0.02, file + " " + api + " differs by " + error + "px");
    }
  } finally {
    unregisterLayoutFont(font);
  }
}
console.log(samples.length, "fonts checked in both APIs. Largest advance difference", worst, "px");
