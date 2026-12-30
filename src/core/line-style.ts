import type { HzLine, Line } from "./types.js";

/** Shared horizontal rendering contract. CSS handles expansion, the solver bounds compression. */
export function lineStyle(line: Line | HzLine, opsz: number, liga = true, ital = 0): ReturnType<typeof createStyle> {
  return createStyle(line, opsz, liga, ital);
}

function createStyle(line: Line | HzLine, opsz: number, liga: boolean, ital: number) {
  const justify = !line.last && line.breakKind !== "hard" && line.segments.length > 1;
  const axes: string[] = [];
  if ("wdth" in line) axes.push(`"wdth" ${line.wdth}`);
  if (ital > 0) axes.push('"ital" 1', `"slnt" ${-ital}`);
  if (opsz > 0) axes.push(`"opsz" ${opsz}`);
  return {
    whiteSpace: "nowrap",
    letterSpacing: "normal",
    wordSpacing: `${line.wordSpacing}px`,
    textAlign: justify ? "justify" : "start",
    textAlignLast: justify ? "justify" : "auto",
    textIndent: "0",
    textTransform: "none",
    textRendering: "geometricPrecision",
    fontKerning: "normal",
    fontOpticalSizing: "none",
    fontVariationSettings: axes.join(", ") || "normal",
    fontVariantLigatures: liga ? "normal" : "no-common-ligatures",
    fontFeatureSettings: liga ? "normal" : '"liga" 0, "clig" 0',
  } as const;
}
