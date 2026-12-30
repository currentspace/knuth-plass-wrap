import type { RichLayoutResult } from "./runs.js";
import { splitUnits } from "./runs.js";

const tags = new Set("a span em strong b i code mark small abbr time cite kbd samp var br wbr".split(" "));
export function supportedInline(tag: string): boolean {
  return tags.has(tag);
}

export interface Leaf {
  node: HTMLElement;
  parent: HTMLElement;
  text: string;
  break?: "wbr" | "hard";
  leading?: number;
  trailing?: number;
  parts?: Leaf[];
  marker?: HTMLElement;
  soft?: HTMLElement;
}

export function unsupportedTree(root: HTMLElement): boolean {
  return root.isContentEditable || !root.textContent.trim() ||
    /[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Common}\p{Script=Inherited}]|[\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(root.textContent) ||
    Array.from(root.querySelectorAll("*")).some((node) =>
      !(node instanceof HTMLElement) || !supportedInline(node.localName) || node.isContentEditable);
}

// Only text leaves are split. Keep authored ancestors (and their listeners)
// in place, including when a link fragments onto several visual lines.
export function collectLeaves(root: HTMLElement, prepared: boolean): { leaves: Leaf[]; parents: Set<HTMLElement>; restore(): void } {
  const leaves: Leaf[] = [];
  const restore: (() => void)[] = [];
  const parents = new Set([root]);
  function walk(parent: HTMLElement) {
    for (const child of Array.from(parent.childNodes)) {
      if (child instanceof Text && child.data) {
        const nodes = splitUnits(child.data).map((text) => {
          const node = document.createElement("span");
          node.dataset.kpUnit = "";
          node.style.pointerEvents = "none";
          node.textContent = text;
          leaves.push({ node, parent, text });
          return node;
        });
        child.replaceWith(...nodes);
        restore.push(() => {
          if (nodes.every((node, i) => node.parentNode === parent &&
              node.childNodes.length === 1 && node.firstChild instanceof Text &&
              (i === 0 || nodes[i - 1].nextSibling === node)) &&
              nodes.map((node) => node.textContent).join("") === child.data) {
            nodes[0].replaceWith(child);
            for (const node of nodes.slice(1)) node.remove();
          } else {
            for (const node of nodes) node.replaceWith(...node.childNodes);
          }
        });
      } else if (child instanceof HTMLElement) {
        if (prepared && child.hasAttribute("data-kp-unit")) {
          leaves.push({ node: child, parent, text: child.textContent });
        } else if (child.localName === "br" || child.localName === "wbr") {
          leaves.push({ node: child, parent, text: "", break: child.localName === "br" ? "hard" : "wbr" });
        } else {
          parents.add(child);
          walk(child);
        }
      }
    }
  }
  walk(root);
  return { leaves, parents, restore: () => { for (const undo of restore) undo(); } };
}

// Each word owns one stable set of syllable spans. Turning a dictionary
// breakpoint on changes CSS and a wbr's display, never the word's text.
const markSheets = new WeakMap<Node, { style: HTMLStyleElement; count: number }>();
export function retainMarks(root: HTMLElement): () => void {
  const scope = root.getRootNode();
  let sheet = markSheets.get(scope);
  if (!sheet) {
    const style = document.createElement("style");
    style.textContent = '[data-kp-auto]::after { content: "-"; content: "-" / ""; }';
    (scope instanceof ShadowRoot ? scope : document.head).append(style);
    sheet = { style, count: 0 };
    markSheets.set(scope, sheet);
  }
  sheet.count++;
  const entry = sheet;
  return () => {
    if (--entry.count === 0) {
      entry.style.remove();
      markSheets.delete(scope);
    }
  };
}

function joinParts(leaf: Leaf): void {
  if (!leaf.parts) return;
  for (const part of leaf.parts) {
    part.marker?.remove();
    part.soft?.replaceWith(...part.soft.childNodes);
    part.node.replaceWith(...part.node.childNodes);
  }
  leaf.node.normalize();
  leaf.parts = undefined;
}

export function restoreParts(leaves: Leaf[]): void {
  for (const leaf of leaves) joinParts(leaf);
}

export function displayParts(leaves: Leaf[], layout: RichLayoutResult): Leaf[] {
  const result: Leaf[] = [];
  let pos = 0;
  for (const [i, leaf] of leaves.entries()) {
    const start = pos;
    while (pos < layout.fragments.length && layout.fragments[pos].runId === String(i)) pos++;
    const count = pos - start;
    const authored = leaf.text.endsWith("\u00ad");
    const last = layout.fragments[pos - 1];
    const line = layout.lines[last.lineIndex];
    const edge = line.breakKind === "unicode" && line.end === pos;
    if (count <= 1 && !authored && !edge && leaf.parts?.length !== 1) {
      joinParts(leaf);
      result.push(leaf);
      continue;
    }
    const pieces = layout.fragments.slice(start, pos).map((part) =>
      leaf.text.slice(part.utf16Start, part.utf16End));
    if (leaf.parts?.length !== count || leaf.parts.some((part, j) => part.text !== pieces[j]) ||
        (edge && !leaf.parts[count - 1].marker)) {
      joinParts(leaf);
      const nodes = document.createDocumentFragment();
      leaf.parts = pieces.map((text, j) => {
        const node = document.createElement("span");
        node.dataset.kpPart = "";
        node.style.pointerEvents = "none";
        node.textContent = text;
        nodes.append(node);
        const part: Leaf = { node, text, parent: leaf.parent };
        // Some engines still break at a soft hyphen between two nowrap
        // spans. Retain that source character for copying, but use the
        // same explicit mark and break opportunity as dictionary splits.
        if (authored && text.endsWith("\u00ad")) {
          part.soft = document.createElement("span");
          part.soft.dataset.kpSoft = "";
          part.soft.textContent = "\u00ad";
          node.textContent = text.slice(0, -1);
          node.append(part.soft);
        }
        if (j < pieces.length - 1 || part.soft || edge) {
          part.marker = document.createElement("wbr");
          part.marker.dataset.kpDiscretionary = "";
          part.marker.style.display = "none";
          nodes.append(part.marker);
        }
        return part;
      });
      leaf.node.style.cssText = "pointer-events: none";
      delete leaf.node.dataset.kpLineIndex;
      leaf.node.replaceChildren(nodes);
    }
    leaf.parts[0].leading = leaf.leading;
    leaf.parts[count - 1].trailing = leaf.trailing;
    result.push(...leaf.parts);
  }
  return result;
}

export function clearStyles(leaves: Leaf[]): void {
  for (const leaf of leaves) {
    if (leaf.break) continue;
    if (leaf.parts) clearStyles(leaf.parts);
    if (leaf.marker) leaf.marker.style.display = "none";
    if (leaf.soft) leaf.soft.hidden = false;
    leaf.node.style.cssText = "pointer-events: none";
    delete leaf.node.dataset.kpAuto;
    delete leaf.node.dataset.kpLineIndex;
  }
}

// The browser can round advances differently at inline boundaries. Collect
// all modest residuals first, then batch one CSS update and recheck. Never
// change the optimizer's breaks, tracking, or minimum gap widths.
export function verifyLines(leaves: Leaf[], layout: RichLayoutResult, correct = true): string | null {
  const fixes: [HTMLElement, "wordSpacing" | "marginInlineEnd", number][] = [];
  const range = document.createRange();
  let previousBottom = -Infinity;
  for (const [index, line] of layout.lines.entries()) {
    let top = -Infinity;
    let bottom = Infinity;
    let left = Infinity;
    let right = -Infinity;
    let expected = line.naturalWidth + line.adjustment;
    // A text Range includes internal box edges but excludes decoration
    // outside the first and last visible glyphs.
    let outerEnd = 0;
    for (let i = line.start; i < line.end; i++) {
      const { text, node } = leaves[i];
      if (!/[^ \t\n\f\r\u00ad]/u.test(text)) continue;
      if (left === Infinity) expected -= leaves[i].leading ?? 0;
      outerEnd = leaves[i].trailing ?? 0;
      range.selectNodeContents(node);
      // Firefox can include a discarded final space in the text range.
      if (i + 1 === line.end && line.breakKind === "space" && node.firstChild instanceof Text) {
        range.setEnd(node.firstChild, text.replace(/[ \t\n\f\r]+$/u, "").length);
      }
      const rects = node.hasAttribute("data-kp-auto") ? node.getClientRects() : range.getClientRects();
      for (const rect of rects) {
        if (rect.width === 0) continue;
        top = Math.max(top, rect.top);
        bottom = Math.min(bottom, rect.bottom);
        left = Math.min(left, rect.left);
        right = Math.max(right, rect.right);
      }
    }
    expected -= outerEnd;
    if (left === Infinity && expected === 0) continue;
    if (top >= bottom || bottom <= previousBottom + 0.5) {
      return "Unexpected browser break on line " + String(index + 1);
    }
    const delta = expected - (right - left);
    if (correct && Math.abs(delta) > 0.5 && Math.abs(delta) <= 2 && line.breakKind !== "end" && line.breakKind !== "hard") {
      const gaps = layout.fragments.slice(line.start, line.end).filter((f) => f.gapWidth > 0 || f.interCharacterSpacing > 0);
      // Leave room for the browser to round each inter-character margin.
      const reserve = gaps.some((f) => f.interCharacterSpacing || f.fontStretch !== 100) && delta > 0 ? 0.4 : 0;
      const perGap = (delta - reserve) / gaps.length;
      if (gaps.length && Math.abs(perGap) <= 0.5) {
        for (let i = line.start; i < line.end; i++) {
          const { gapWidth, minGapWidth, interCharacterSpacing } = layout.fragments[i];
          const node = leaves[i].node;
          if (gapWidth) {
            const spacing = parseFloat(node.style.wordSpacing) + perGap;
            fixes.push([node, "wordSpacing", Math.max(minGapWidth - gapWidth, spacing)]);
          } else if (interCharacterSpacing) {
            const spacing = (parseFloat(node.style.marginInlineEnd) || 0) + perGap;
            fixes.push([node, "marginInlineEnd", Math.max(0, spacing)]);
          }
        }
        previousBottom = bottom;
        continue;
      }
    }
    if (Math.abs(delta) > 1) {
      return "Line " + String(index + 1) + " measured " + (right - left).toFixed(2) +
        "px, expected " + expected.toFixed(2) + "px";
    }
    previousBottom = bottom;
  }
  if (fixes.length) {
    for (const [node, property, value] of fixes) node.style[property] = String(value) + "px";
    return verifyLines(leaves, layout, false);
  }
  return null;
}

export function copyRich(event: ClipboardEvent): void {
  const root = event.currentTarget;
  const selection = document.getSelection();
  if (!(root instanceof HTMLElement) || event.defaultPrevented || !event.clipboardData ||
      selection?.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  if (!root.contains(common)) return;
  const holder = document.createElement("div");
  let contents: Node = range.cloneContents();
  // cloneContents omits ancestors shared by both endpoints of a partial link.
  let parent = common instanceof HTMLElement ? common : common.parentElement;
  while (parent && parent !== root) {
    const shell = parent.cloneNode(false);
    shell.appendChild(contents);
    contents = shell;
    parent = parent.parentElement;
  }
  holder.append(contents);
  for (const hint of holder.querySelectorAll("[data-kp-discretionary]")) hint.remove();
  for (const node of holder.querySelectorAll("[data-kp-unit], [data-kp-part], [data-kp-soft]")) node.replaceWith(...node.childNodes);
  event.clipboardData.setData("text/html", holder.innerHTML);
  for (const br of holder.querySelectorAll("br")) br.replaceWith("\n");
  event.clipboardData.setData("text/plain", holder.textContent);
  event.preventDefault();
}
