import type { HzLine, Line } from "./types.js";

/** Shared horizontal rendering contract. CSS handles expansion, the solver bounds compression. */
export function lineStyle(line: Line | HzLine, opsz: number, liga = true): ReturnType<typeof createStyle> {
  return createStyle(line, opsz, liga);
}

function createStyle(line: Line | HzLine, opsz: number, liga: boolean) {
  const justify = !line.last && line.breakKind !== "hard" && line.segments.length > 1;
  const axes: string[] = [];
  if ("wdth" in line && line.wdth !== 100) axes.push(`"wdth" ${line.wdth}`);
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
    fontVariantLigatures: liga ? "common-ligatures" : "no-common-ligatures",
    fontFeatureSettings: liga
      ? '"kern" 1, "liga" 1, "clig" 1'
      : '"kern" 1, "liga" 0, "clig" 0',
  } as const;
}
