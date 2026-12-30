import { SIMILAR_DEM, SPACE_SHRINK_RATIO } from "./constants.js";
import { prepareRuns, solveRuns } from "./wasm.js";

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
  /** Override automatic dictionary breaks for this run. */
  hyphenate?: boolean;
  /** Set false to suppress authored soft hyphens (CSS hyphens: none). */
  softHyphens?: boolean;
  /** Fixed inline padding and border in CSS px, counted once per edge. */
  inlineStart?: number;
  inlineEnd?: number;
}

export interface BreakRun {
  id: string;
  break: "wbr" | "hard";
}

export interface RichLayoutOptions {
  lineWidth: number;
  /** TeX uses integer badness, classic demerits and one-third shrink. */
  profile?: "web" | "tex";
  /** Relative to the natural space advance. Stretch is a badness scale, not a hard limit. */
  spacing?: {
    stretch?: number;
    shrink?: number;
    /** Pull wider spaces toward the first interword space, from 0 to 1. */
    pull?: number;
  };
  /** Fraction of the built-in punctuation protrusion, from 0 to 1. True selects 1. */
  opticalMargin?: boolean | number;
  /** Absolute wdth coordinates. Only registered fonts with this axis participate. */
  hz?: { min: number; max: number };
  similarityDemerits?: number;
  /** Use loaded dictionaries for eligible words. */
  hyphenate?: boolean;
  /** Maximum letter spacing change in em, from 0 to 0.05. */
  tracking?: number;
  /** Soft minimum final-line fill as a fraction of the measure. */
  lastLineMinWidth?: number;
}

export interface ChosenBreak {
  runId: string;
  utf16Offset: number;
  kind: "space" | "unicode" | "wbr" | "hyphen" | "soft-hyphen" | "hard" | "end";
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
  /** Smallest permitted gap after pulling wide spaces and applying shrink. */
  minGapWidth: number;
  /** Actual wdth coordinate for this fragment after fitting. */
  fontStretch: number;
  /** Extra advance after an unbroken East Asian boundary, in CSS px. */
  interCharacterSpacing: number;
}

export interface RichLine {
  /** Half-open range in the fragments array. */
  start: number;
  end: number;
  /** Advance at the selected axes, before gap and tracking adjustments. */
  naturalWidth: number;
  /** Logical start and end protrusion in CSS px. */
  opticalStart: number;
  opticalEnd: number;
  /** Signed tracking adjustment in em for each run on this line. */
  tracking: number;
  /** Total spacing change in CSS px (tracking, word and inter-character spacing). */
  adjustment: number;
  missingGlyphs: boolean;
  overfull: boolean;
  breakKind: ChosenBreak["kind"];
}

export interface RichLayoutResult {
  lines: RichLine[];
  fragments: RunFragment[];
  breaks: ChosenBreak[];
}

export interface Unit {
  text: string;
  style: number | null;
  gap: boolean;
  leading: number;
  trailing: number;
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

function bounded(value: number | undefined, max: number, name: string): number {
  if (value === undefined) return 0;
  if (!Number.isFinite(value) || value < 0 || value > max) throw new RangeError("Invalid " + name);
  return value;
}

/** Shape styled runs with HTML whitespace collapsing and source-relative UTF-16 offsets. */
export function layoutRuns(runs: readonly (TextRun | BreakRun)[], options: RichLayoutOptions): RichLayoutResult {
  return composeRuns(runs, options);
}

export type BrowserMeasure = (units: Unit[], styles: { font: number }[]) => number[][];

/** Internal adapter shared by the registered-font and browser measurement paths. */
export function composeRuns(runs: readonly (TextRun | BreakRun)[], options: RichLayoutOptions, measure?: BrowserMeasure): RichLayoutResult {
  const width = positive(options.lineWidth, "lineWidth");
  const opticalMargin = typeof options.opticalMargin === "boolean" ? Number(options.opticalMargin)
    : bounded(options.opticalMargin, 1, "opticalMargin");
  const hzMin = options.hz ? positive(options.hz.min, "hz.min") : 0;
  const hzMax = options.hz ? positive(options.hz.max, "hz.max") : 0;
  if (hzMin > hzMax) throw new RangeError("Invalid hz range");
  const tex = options.profile === "tex";
  const stretch = positive(options.spacing?.stretch ?? 0.5, "spacing.stretch");
  const shrink = bounded(options.spacing?.shrink ?? (tex ? 1 / 3 : SPACE_SHRINK_RATIO), 1, "spacing.shrink");
  const pull = bounded(options.spacing?.pull, 1, "spacing.pull");
  const tracking = bounded(options.tracking, 0.05, "tracking");
  const ending = bounded(options.lastLineMinWidth, 1, "lastLineMinWidth");
  const ids = new Set<string>();
  const units: Unit[] = [];
  const source: RunFragment[] = [];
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
      units.push({ text: "", style: null, gap: false, leading: 0, trailing: 0, opportunity: hard || (hasText && !pending) ? run.break : "none" });
      source.push({ runId: run.id, utf16Start: 0, utf16End: 0, lineIndex: 0, gapWidth: 0, gapAdjustment: 0, minGapWidth: 0, interCharacterSpacing: 0, fontStretch: 100 });
      if (hard) { hasText = false; pending = undefined; }
      continue;
    }

    const stretch = positive(run.fontStretch ?? 100, "fontStretch");
    const settings = {
      font: run.font, fontSize: positive(run.fontSize, "fontSize"),
      fontWeight: positive(run.fontWeight ?? 400, "fontWeight"), stretch,
      opsz: run.opsz ?? run.fontSize, ital: run.fontStyle && run.fontStyle !== "normal" ? 12 : 0,
      lang: run.lang ?? "en", liga: run.liga ?? true,
      nowrap: run.nowrap ?? false,
      hyphenate: !run.nowrap && (run.hyphenate ?? options.hyphenate ?? false),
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
      const unit: Unit = {
        text, style, gap: false, opportunity: soft && run.softHyphens !== false && !run.nowrap && hasText ? "soft-hyphen" : "none",
        leading: offset === 0 ? bounded(run.inlineStart, Infinity, "inlineStart") : 0,
        trailing: offset + piece.length === run.text.length ? bounded(run.inlineEnd, Infinity, "inlineEnd") : 0,
      };
      if (!soft && text !== piece && hasText) pending ??= { unit, nowrap: !!run.nowrap };
      units.push(unit);
      source.push({
        runId: run.id, utf16Start: offset, utf16End: offset + piece.length,
        lineIndex: 0, gapWidth: 0, gapAdjustment: 0, minGapWidth: 0, interCharacterSpacing: 0, fontStretch: stretch,
      });
      offset += piece.length;
    }
  }
  const lines: RichLine[] = [];
  const breaks: ChosenBreak[] = [];
  if (units.length) {
    const last = units[units.length - 1];
    if (last.opportunity !== "hard") last.opportunity = "end";
    const prepared = measure ? prepareRuns(units, styles) : undefined;
    const input = prepared?.[0] ?? units;
    const result = solveRuns(input, styles, width, options.similarityDemerits ?? (tex ? 0 : SIMILAR_DEM),
      { tracking, lastLineMinWidth: ending, tex, stretch, shrink, pull, opticalMargin, hzMin, hzMax },
      measure?.(input, styles));
    const splits = prepared?.[1] ?? result.splits;
    let split = 0;
    for (const [i, part] of source.entries()) {
      let start = part.utf16Start;
      while (split < splits.length && splits[split][0] === i) {
        const end = part.utf16Start + splits[split++][1];
        fragments.push({ ...part, utf16Start: start, utf16End: end });
        start = end;
      }
      part.utf16Start = start;
      fragments.push(part);
    }
    for (const { gaps, adjustments, widths, interCharacter, ...line } of result.lines) {
      const kind = line.breakKind;
      const end = fragments[line.end - 1];
      breaks.push({ kind, runId: end.runId, utf16Offset: end.utf16End, syntheticHyphen: kind === "soft-hyphen" || kind === "hyphen" });
      for (let i = line.start; i < line.end; i++) {
        fragments[i].lineIndex = lines.length;
        if (widths[i - line.start] > 0) fragments[i].fontStretch = widths[i - line.start];
        fragments[i].interCharacterSpacing = interCharacter[i - line.start];
        const gap = gaps[i - line.start];
        fragments[i].gapWidth = gap;
        fragments[i].minGapWidth = (gap - Math.max(0, gap - result.primarySpace) * pull) * (1 - shrink);
        fragments[i].gapAdjustment = adjustments[i - line.start];
      }
      lines.push(line);
    }
  }
  return { lines, fragments, breaks };
}
