import type { RichLayoutResult, TextRun } from "../core/runs";
import type reference from "./tex-reference.json";

export type Sample = typeof reference.fixtures[number];

export function sampleRuns(sample: Sample, fonts: Map<string, number>): TextRun[] {
  const runs: TextRun[] = [];
  function add(start: number, end: number, file = sample.file, size = sample.size, weight = 400) {
    if (start === end) return;
    const font = fonts.get(file);
    if (font === undefined) throw new Error("Missing " + file);
    runs.push({ id: String(start), text: sample.source.slice(start, end), font, fontSize: size, fontWeight: weight });
  }
  let offset = 0;
  for (const span of sample.spans) {
    add(offset, span.start);
    add(span.start, span.end, span.file, span.size, span.weight);
    offset = span.end;
  }
  add(offset, sample.source.length);
  return runs;
}

export function sampleLines(layout: RichLayoutResult): number[][] {
  return layout.breaks.map((b, i) => [Number(b.runId) + b.utf16Offset, layout.lines[i].naturalWidth]);
}

export function compareLines(lines: number[][], reference: number[][]): { matched: number; errors: number[]; exact: boolean } {
  let matched = 0;
  const errors = [];
  const expected = new Map(reference.map(([end], i) => [end, i]));
  for (const [i, [end, width]] of lines.entries()) {
    const j = expected.get(end);
    if (j === undefined) continue;
    if (i < lines.length - 1) matched++;
    if ((lines[i - 1]?.[0] ?? 0) === (reference[j - 1]?.[0] ?? 0)) {
      errors.push(Math.abs(width - reference[j][1]));
    }
  }
  return { matched, errors, exact: matched === lines.length - 1 && lines.length === reference.length };
}
