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
}

export function unsupportedTree(root: HTMLElement): boolean {
  return root.isContentEditable || !root.textContent.trim() ||
    /[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]|[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(root.textContent) ||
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

export function clearStyles(leaves: Leaf[]): void {
  for (const leaf of leaves) {
    if (leaf.break) continue;
    leaf.node.style.cssText = "pointer-events: none";
    delete leaf.node.dataset.kpLineIndex;
  }
}

// Range is a pass/fail check only. No DOM width feeds back into shaping.
export function verifyLines(leaves: Leaf[], layout: RichLayoutResult): string | null {
  const range = document.createRange();
  let previousBottom = -Infinity;
  for (const [index, line] of layout.lines.entries()) {
    let top = -Infinity;
    let bottom = Infinity;
    let left = Infinity;
    let right = -Infinity;
    let expected = line.naturalWidth;
    for (let i = line.start; i < line.end; i++) {
      expected += layout.fragments[i].gapAdjustment;
      const { text, node } = leaves[i];
      if (!/[^ \t\n\f\r\u00ad]/u.test(text)) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width === 0) continue;
        top = Math.max(top, rect.top);
        bottom = Math.min(bottom, rect.bottom);
        left = Math.min(left, rect.left);
        right = Math.max(right, rect.right);
      }
    }
    if (left === Infinity && expected === 0) continue;
    if (top >= bottom || bottom <= previousBottom + 0.5) {
      return "Unexpected browser break on line " + String(index + 1);
    }
    if (Math.abs(right - left - expected) > 1) {
      return "Line " + String(index + 1) + " measured " + (right - left).toFixed(2) +
        "px, expected " + expected.toFixed(2) + "px";
    }
    previousBottom = bottom;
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
  for (const node of holder.querySelectorAll("[data-kp-unit]")) node.replaceWith(...node.childNodes);
  event.clipboardData.setData("text/html", holder.innerHTML);
  for (const br of holder.querySelectorAll("br")) br.replaceWith("\n");
  event.clipboardData.setData("text/plain", holder.textContent);
  event.preventDefault();
}
