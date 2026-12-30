export interface LayoutMetrics {
  lines: number;
  gapSpread: number | null;
  lastLineFill: number | null;
  overhang: number;
  hyphens: number;
  widestGap: number | null;
  linkLines: number;
  originalLink: boolean | null;
  /** Visible source characters per line, excluding whitespace and generated hyphens. */
  lineText: string[];
  microLines: number;
  elapsedMs: number | null;
}

export const EMPTY_METRICS: LayoutMetrics = {
  lines: 0,
  gapSpread: null,
  lastLineFill: null,
  overhang: 0,
  hyphens: 0,
  widestGap: null,
  linkLines: 0,
  originalLink: null,
  lineText: [],
  microLines: 0,
  elapsedMs: null,
};

interface TokenRect {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface VisualLine {
  center: number;
  tokens: TokenRect[];
}

function tokenRects(root: HTMLElement): TokenRect[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const result: TokenRect[] = [];
  let node = walker.nextNode();

  while (node) {
    const text = node.textContent ?? "";
    for (const match of text.matchAll(/\S+/gu)) {
      const start = match.index;
      range.setStart(node, start);
      range.setEnd(node, start + match[0].length);
      const generated = node.parentElement?.dataset.hyphenated === "true" &&
        start + match[0].length === text.length && match[0].endsWith("-");
      const source = generated ? match[0].slice(0, -1) : match[0];
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.1 && r.height > 0.1);
      for (const [i, rect] of rects.entries()) {
        // Font or bidi boundaries may produce multiple boxes for a single
        // token. Only assign its source characters once.
        result.push({
          text: i === 0 ? source.replace(/[\u00ad\u200b\u2060]/gu, "") : "",
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        });
      }
    }
    node = walker.nextNode();
  }

  // Include the generated mark at the end of the local fragment, too.
  for (const part of root.querySelectorAll("[data-kp-auto]")) {
    const range = document.createRange();
    range.selectNodeContents(part);
    const { right, top, bottom } = part.getBoundingClientRect();
    const left = range.getBoundingClientRect().right;
    if (right > left) result.push({ text: "", left, right, top, bottom });
  }
  // Justif paints discretionary hyphens using an empty span with ::after.
  // Include its geometry in the line extent, without adding to source length.
  for (const mark of root.querySelectorAll(".justif-hyphen")) {
    const { left, right, top, bottom } = mark.getBoundingClientRect();
    if (right > left) result.push({ text: "", left, right, top, bottom });
  }
  return result;
}

function groupVisualLines(rects: TokenRect[]): VisualLine[] {
  const lines: VisualLine[] = [];
  const sorted = [...rects].sort(
    (first, second) => first.top - second.top || first.left - second.left,
  );

  for (const rect of sorted) {
    const center = (rect.top + rect.bottom) / 2;
    let line = lines.find(
      (candidate) => Math.abs(candidate.center - center) < 2.5,
    );
    if (!line) {
      line = { center, tokens: [] };
      lines.push(line);
    }
    line.tokens.push(rect);
  }

  lines.sort((first, second) => first.center - second.center);
  for (const line of lines) {
    line.tokens.sort((first, second) => first.left - second.left);
    const merged: TokenRect[] = [];
    for (const token of line.tokens) {
      const previous =
        merged.length > 0 ? merged[merged.length - 1] : undefined;
      if (previous && token.left - previous.right <= 0.5) {
        previous.text += token.text;
        previous.right = Math.max(previous.right, token.right);
        previous.top = Math.min(previous.top, token.top);
        previous.bottom = Math.max(previous.bottom, token.bottom);
      } else {
        merged.push({ ...token });
      }
    }
    line.tokens = merged;
  }
  return lines;
}

function countAdjustedLines(
  root: HTMLElement,
  visualLines: VisualLine[],
): number {
  const adjustedCenters: number[] = [];

  for (const element of Array.from(
    root.querySelectorAll<HTMLElement>("[data-microtype='true'], [data-kp-line-index], .justif-seg"),
  )) {
    let adjusted = element.dataset.microtype === "true";
    if (element.classList.contains("justif-seg") || element.hasAttribute("data-kp-line-index")) {
      const letterSpacing = Math.abs(
        parseFloat(element.style.letterSpacing) || 0,
      );
      const stretch = element.style.getPropertyValue("font-stretch");
      adjusted =
        letterSpacing > 0.001 ||
        element.style.fontVariationSettings.includes('"wdth"') ||
        (stretch !== "" && stretch !== "100%");
    }
    if (!adjusted) continue;
    const rect = element.getBoundingClientRect();
    if (rect.height > 0) {
      adjustedCenters.push((rect.top + rect.bottom) / 2);
    }
  }

  const matched = new Set<number>();
  for (const center of adjustedCenters) {
    let closest = -1;
    let distance = Number.POSITIVE_INFINITY;
    visualLines.forEach((line, index) => {
      const next = Math.abs(line.center - center);
      if (next < distance) {
        distance = next;
        closest = index;
      }
    });
    if (closest >= 0 && distance < 8) matched.add(closest);
  }
  return matched.size;
}

export function analyzeLayout(
  root: HTMLElement,
  targetWidth: number,
  elapsedMs: number | null,
  sourceLink: HTMLAnchorElement | null,
): LayoutMetrics {
  const rects = tokenRects(root);
  const lines = groupVisualLines(rects);
  const rootRect = root.getBoundingClientRect();
  const gaps: number[] = [];

  lines.slice(0, -1).forEach((line) => {
    for (let index = 1; index < line.tokens.length; index++) {
      const token = line.tokens[index];
      const previous = line.tokens[index - 1];
      const gap = token.left - previous.right;
      if (gap > 0.5) gaps.push(gap);
    }
  });

  const last = lines.length > 0 ? lines[lines.length - 1] : undefined;
  const lastLineFill =
    last && last.tokens.length > 0
      ? ((Math.max(...last.tokens.map((token) => token.right)) -
          Math.min(...last.tokens.map((token) => token.left))) /
          targetWidth) *
        100
      : null;

  const minLeft =
    rects.length > 0
      ? Math.min(...rects.map((rect) => rect.left))
      : rootRect.left;
  const maxRight =
    rects.length > 0
      ? Math.max(...rects.map((rect) => rect.right))
      : rootRect.right;
  const overhang = Math.max(
    0,
    rootRect.left - minLeft,
    maxRight - rootRect.right,
  );
  const gapSpread =
    gaps.length > 1 ? Math.max(...gaps) - Math.min(...gaps) : null;

  const link = root.querySelector("a");
  const linkRows = new Set<number>();
  if (link) {
    for (const rect of link.getClientRects()) {
      if (rect.width > 0) linkRows.add(Math.round(rect.top));
    }
  }
  return {
    lines: lines.length,
    gapSpread,
    lastLineFill,
    overhang,
    hyphens:
      root.querySelectorAll(".justif-hyphen, [data-kp-auto], [data-hyphenated='true']").length,
    widestGap: gaps.length ? Math.max(...gaps) : null,
    originalLink: link && sourceLink ? link === sourceLink : null,
    linkLines: linkRows.size,
    lineText: lines.map((line) => line.tokens.map((token) => token.text).join("")),
    microLines: countAdjustedLines(root, lines),
    elapsedMs,
  };
}

export function scheduleAnalysis(
  root: HTMLElement,
  width: number,
  elapsedMs: number | null,
  onMetrics: (metrics: LayoutMetrics) => void,
  sourceLink: HTMLAnchorElement | null,
): () => void {
  const frame = requestAnimationFrame(() => {
    onMetrics(analyzeLayout(root, width, elapsedMs, sourceLink));
  });
  return () => cancelAnimationFrame(frame);
}

export function metricEqual(
  first: LayoutMetrics,
  second: LayoutMetrics,
): boolean {
  return (
    first.lines === second.lines &&
    first.gapSpread === second.gapSpread &&
    first.lastLineFill === second.lastLineFill &&
    first.overhang === second.overhang &&
    first.hyphens === second.hyphens &&
    first.widestGap === second.widestGap &&
    first.originalLink === second.originalLink &&
    first.linkLines === second.linkLines &&
    first.lineText.every((text, i) => text === second.lineText[i]) &&
    first.microLines === second.microLines &&
    first.elapsedMs === second.elapsedMs
  );
}
