import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { COMPARISON_CASES, COMPARISON_FONTS } from "../src/demo/comparison-data.ts";

const scaledPoints = 65536 * 72.27 / 96;
const sp = (px) => Math.round(px * scaledPoints) + "sp";
const text = (id) => COMPARISON_CASES.find((c) => c.id === id).text;
const code = "white-space\u00a0token";
const strong = "strong warnings";
const samples = [
  ["Editorial", "source-sans", text("balanced")],
  ["Narrow", "eb-garamond", text("narrow")],
  ["Optical size", "literata", text("variable")],
  ["Discretionaries", "source-sans", "Ty\u00adpog\u00adra\u00adphy is the art and tech\u00adnique of ar\u00adrang\u00ading type to make writ\u00adten lan\u00adguage leg\u00adi\u00adble, read\u00adable, and ap\u00adpeal\u00ading when dis\u00adplayed. The ar\u00adrange\u00adment of type in\u00advolves se\u00adlect\u00ading type\u00adfaces, point sizes, line lengths, line spac\u00ading, and let\u00adter spac\u00ading."],
  ["Mixed faces", "source-sans", text("inline").replace("white-space token", code), "mixed"],
  ["English", "source-sans", text("hyphenation"), "english"],
];

// No layout-engine code or measurements enter the TeX job.
function paragraph(source, mode) {
  assert.match(source, /^[a-zA-Z ,.\u00ad\u00a0-]+$/u);
  if (mode === "mixed") {
    return source.replace(strong, "{\\kpstrong " + strong + "}")
      .replace(code, "\\hbox{\\kpmono white-space token}");
  }
  return source.replaceAll("\u00ad", "\\-");
}

// Validate every visible character against the original, including glyph
// substitutions such as fi ligatures. Keep UTF-16 offsets into the source.
function lineEnd(source, start, glyphs) {
  const rendered = glyphs.normalize("NFKC").trimEnd();
  let end = start;
  for (const letter of rendered.replace(/-$/u, "")) {
    if (source[end] === "\u00ad") end++;
    assert.equal(source[end]?.normalize("NFKC"), letter, rendered + " at " + end);
    end++;
  }
  assert.equal(rendered.endsWith("-"), end < source.length && source[end] !== " ", rendered);
  return end + Number(source[end] === " " || source[end] === "\u00ad");
}

export function generateReference(widths) {
  const cwd = mkdtempSync(join(tmpdir(), "kp-reference-"));
  const read = (name) => readFileSync(join(cwd, name), "utf8");
  try {
    copyFileSync(new URL("../public/fonts/DMMono-Regular.ttf", import.meta.url), join(cwd, "mono.ttf"));
    const cases = ["\\newfontfamily\\kpcode[Renderer=HarfBuzz,Path=./]{mono.ttf}",
      "\\def\\kpmono{\\fontsize{" + sp(13) + "}{18pt}\\kpcode}"];
    const fixtures = samples.map(([label, id, source, mode], i) => {
      const font = COMPARISON_FONTS.find((f) => f.id === id);
      const file = "face" + i + ".ttf";
      copyFileSync(new URL("../public/" + font.fileUrl.slice(1), import.meta.url), join(cwd, file));
      const axes = "wght=400" + (id === "literata" ? ",opsz=" + font.size : "");
      cases.push("\\begingroup\\fontsize{" + sp(font.size) + "}{20pt}\\selectfont" +
        "\\fontspec[Renderer=HarfBuzz,Path=./,Ligatures=Common,Kerning=On,RawFeature={axis={" + axes + "}}]{" + file + "}");
      const spans = [];
      if (mode === "mixed") {
        cases.push("\\newfontfamily\\kpstrong[Renderer=HarfBuzz,Path=./,RawFeature={axis={wght=700}}]{" + file + "}");
        spans.push({ start: source.indexOf(strong), end: source.indexOf(strong) + strong.length, weight: 700 },
          { start: source.indexOf(code), end: source.indexOf(code) + code.length, file: "DMMono-Regular.ttf", size: 13 });
      }
      if (mode === "english") cases.push("\\language=0\\lefthyphenmin=2\\righthyphenmin=3");
      const columns = widths.map((width, index) => {
        const number = i * widths.length + index;
        cases.push("\\setbox0=\\vbox{\\hsize=" + sp(width) + "\\directlua{sample=" + number +
          "}\\noindent " + paragraph(source, mode) + "\\par}");
        return { width, lines: [] };
      });
      cases.push("\\endgroup");
      return { label, id, source, spans, auto: mode === "english", size: font.size, file: font.fileLabel, columns };
    });
    copyFileSync(new URL("./tex/reference.lua", import.meta.url), join(cwd, "reference.lua"));
    const template = readFileSync(new URL("./tex/template.tex", import.meta.url), "utf8");
    writeFileSync(join(cwd, "reference.tex"), template.replace("__CASES__", cases.join("\n")));
    let output;
    try {
      output = execFileSync("lualatex", ["--no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", "reference.tex"],
        { cwd, encoding: "utf8", stdio: "pipe", maxBuffer: 16 * 1024 * 1024 });
    } catch (error) {
      throw new Error(error.stdout?.split("\n").slice(-24).join("\n") || error.message, { cause: error });
    }
    assert.doesNotMatch(output, /Missing character|Overfull \\hbox/u);
    const px = (n) => Number((n / scaledPoints).toFixed(4));
    for (const record of read("lines.tsv").trim().split("\n")) {
      const [index, natural, actual, glyphs] = record.split("\t");
      const number = Number(index);
      const sample = fixtures[Math.floor(number / widths.length)];
      const column = sample.columns[number % widths.length];
      const end = lineEnd(sample.source, column.lines.at(-1)?.[0] ?? 0, glyphs);
      assert.ok(end > (column.lines.at(-1)?.[0] ?? 0) && end <= sample.source.length, record);
      assert.ok(Math.abs(px(actual) - column.width) < 0.01 || (actual === natural && px(natural) < column.width), record);
      column.lines.push([end, px(natural)]);
    }
    for (const sample of fixtures) {
      for (const column of sample.columns) assert.equal(column.lines.at(-1)?.[0], sample.source.length);
    }
    const engine = output.split("\n")[0].replace("This is ", "").trim();
    return { engine, fixtures };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const widths = Array.from({ length: 15 }, (_, i) => 240 + i * 20);
  const data = generateReference(widths);
  const output = new URL("../src/demo/tex-reference.json", import.meta.url);
  if (process.argv.includes("--check")) {
    assert.deepEqual(data, JSON.parse(readFileSync(output, "utf8")));
  } else {
    writeFileSync(output, JSON.stringify(data, null, 2).replace(/\[\s+(\d+),\s+([\d.]+)\s+\]/gu, "[$1, $2]") + "\n");
  }
  console.log(data.engine, "verified", widths.length * samples.length, "paragraph layouts");
}
