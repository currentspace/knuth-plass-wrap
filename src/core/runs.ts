import { SIMILAR_DEM } from "./constants.js";
import { solveRuns } from "./wasm.js";

export interface TextRun {
  id: string;
  text: string;
  /** Handle from registerLayoutFont(). */
  font: number;
  fontSize: number;
  fontWeight?: number;
  fontStyle?: "normal" | "italic" | "oblique";
  /** Percentage of normal width. */
  fontStretch?: number;
  opsz?: number;
  lang?: string;
  liga?: boolean;
  nowrap?: boolean;
}

export interface BreakRun {
  id: string;
  break: "wbr" | "hard";
}

export interface RichLayoutOptions {
  lineWidth: number;
  similarityDemerits?: number;
}

export interface ChosenBreak {
  runId: string;
  utf16Offset: number;
  kind: "space" | "wbr" | "soft-hyphen" | "hard" | "end";
  syntheticHyphen: boolean;
}

export interface RunFragment {
  runId: string;
  utf16Start: number;
  utf16End: number;
  lineIndex: number;
  /** Natural width of the retained trailing space, zero at a chosen break. */
  gapWidth: number;
  gapAdjustment: number;
  fontStretch: number;
}

export interface RichLine {
  /** Half-open range in the fragments array. */
  start: number;
  end: number;
  naturalWidth: number;
  missingGlyphs: boolean;
  overfull: boolean;
  breakKind: ChosenBreak["kind"];
}

export interface RichLayoutResult {
  lines: RichLine[];
  fragments: RunFragment[];
  breaks: ChosenBreak[];
}

interface Unit {
  text: string;
  style: number | null;
  gap: boolean;
  opportunity: ChosenBreak["kind"] | "none";
}

/** Width-independent partitions shared by the solver, DOM and server renderer. */
export function splitUnits(text: string): string[] {
  return text.match(/[^\t\n\r\f \u00ad]*\u00ad|[^\t\n\r\f \u00ad]+[\t\n\r\f ]*|[\t\n\r\f ]+/gu) ?? [];
}

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError("Invalid " + name);
  return value;
}

/** Shape styled runs with HTML whitespace collapsing and source-relative UTF-16 offsets. */
export function layoutRuns(runs: readonly (TextRun | BreakRun)[], options: RichLayoutOptions): RichLayoutResult {
  const width = positive(options.lineWidth, "lineWidth");
  const ids = new Set<string>();
  const units: Unit[] = [];
  const fragments: RunFragment[] = [];
  const styles = [];
  const styleIds = new Map<string, number>();
  let hasText = false;
  let pending: { unit: Unit; nowrap: boolean } | undefined;
  for (const run of runs) {
    if (ids.has(run.id)) throw new Error("Duplicate run id " + run.id);
    ids.add(run.id);
    if ("break" in run) {
      const hard = run.break === "hard";
      units.push({ text: "", style: null, gap: false, opportunity: hard || (hasText && !pending) ? run.break : "none" });
      fragments.push({ runId: run.id, utf16Start: 0, utf16End: 0, lineIndex: 0, gapWidth: 0, gapAdjustment: 0, fontStretch: 100 });
      if (hard) { hasText = false; pending = undefined; }
      continue;
    }

    const stretch = positive(run.fontStretch ?? 100, "fontStretch");
    const settings = {
      font: run.font, fontSize: positive(run.fontSize, "fontSize"),
      fontWeight: positive(run.fontWeight ?? 400, "fontWeight"), stretch,
      opsz: run.opsz ?? run.fontSize, ital: run.fontStyle && run.fontStyle !== "normal" ? 12 : 0,
      lang: run.lang ?? "en", liga: run.liga ?? true,
    };
    const key = JSON.stringify(settings);
    let style = styleIds.get(key);
    if (style === undefined) {
      style = styles.push(settings) - 1;
      styleIds.set(key, style);
    }
    let offset = 0;
    for (const piece of splitUnits(run.text)) {
      const soft = piece.endsWith("\u00ad");
      const text = soft ? piece.slice(0, -1) : piece.replace(/[\t\n\r\f ]+$/u, "");
      if (text) {
        if (pending) {
          pending.unit.gap = true;
          if (!pending.nowrap) pending.unit.opportunity = "space";
          pending = undefined;
        }
        hasText = true;
      }
      const unit: Unit = { text, style, gap: false, opportunity: soft && !run.nowrap && hasText ? "soft-hyphen" : "none" };
      if (!soft && text !== piece && hasText) pending ??= { unit, nowrap: !!run.nowrap };
      units.push(unit);
      fragments.push({
        runId: run.id, utf16Start: offset, utf16End: offset + piece.length,
        lineIndex: 0, gapWidth: 0, gapAdjustment: 0, fontStretch: stretch,
      });
      offset += piece.length;
    }
  }
  const lines: RichLine[] = [];
  const breaks: ChosenBreak[] = [];
  if (units.length) {
    const last = units[units.length - 1];
    if (last.opportunity !== "hard") last.opportunity = "end";
    const result = solveRuns(units, styles, width, options.similarityDemerits ?? SIMILAR_DEM);
    for (const { gaps, ratio, ...line } of result) {
      const kind = units[line.end - 1].opportunity;
      if (kind === "none") throw new Error("Invalid line boundary");
      const end = fragments[line.end - 1];
      breaks.push({ kind, runId: end.runId, utf16Offset: end.utf16End, syntheticHyphen: kind === "soft-hyphen" });
      for (let i = line.start; i < line.end; i++) {
        fragments[i].lineIndex = lines.length;
        fragments[i].gapWidth = gaps[i - line.start];
        fragments[i].gapAdjustment = gaps[i - line.start] * ratio;
      }
      lines.push({ ...line, breakKind: kind });
    }
  }
  return { lines, fragments, breaks };
}
