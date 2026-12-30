import { ensureRawFont } from "../lib/decode-woff2.js";
import { layoutWithSharedFont, retainFont } from "./font-pool.js";
import { loadHyphenationLangs } from "./hyphenation.js";
import { lineStyle } from "./line-style.js";
import { init } from "./wasm.js";
import type { LayoutOptions, Line } from "./types.js";

export interface ParagraphOptions {
  /** URL or bytes for a TTF, OTF or WOFF2 font. */
  font: string | ArrayBuffer;
  lang?: string;
  hyphenate?: boolean;
  hz?: LayoutOptions["hz"];
  similarityDemerits?: number;
  liga?: boolean;
  opsz?: number;
}

export interface ParagraphController {
  /** Resolves after the first layout or a safe return to native text. */
  readonly ready: Promise<void>;
  readonly status: "loading" | "enhanced" | "native" | "destroyed";
  readonly reason: string | null;
  /** Re-read computed typography after changing a stylesheet or theme. */
  refresh(): void;
  /** Disconnect observers, release assets and restore the original text nodes. */
  destroy(): void;
}

interface Face {
  data: ArrayBuffer;
  face: FontFace;
}
let serial = 0;
const faces = new Map<ParagraphOptions["font"], { ready: Promise<Face>; users: number }>();

async function loadFace(source: ParagraphOptions["font"]): Promise<Face> {
  let bytes: ArrayBuffer;
  if (typeof source === "string") {
    const response = await fetch(source);
    if (!response.ok) throw new Error(`Font request failed (${response.status})`);
    bytes = await response.arrayBuffer();
  } else {
    bytes = source;
  }
  const data = await ensureRawFont(bytes);
  const face = new FontFace(`__kp_web_${++serial}`, data, { weight: "1 1000", stretch: "25% 200%" });
  await face.load();
  document.fonts.add(face);
  return { data, face };
}

function acquireFace(source: ParagraphOptions["font"]) {
  const entry = faces.get(source) ?? { ready: loadFace(source), users: 0 };
  faces.set(source, entry);
  entry.users++;
  return {
    ready: entry.ready,
    release: () => {
      if (--entry.users === 0) {
        faces.delete(source);
        void entry.ready.then(({ face }) => document.fonts.delete(face), () => false);
      }
    },
  };
}

function contentWidth(css: CSSStyleDeclaration): number {
  const width = parseFloat(css.width);
  if (css.boxSizing !== "border-box") return width;
  return width - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
    - parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth);
}

// A selection spanning several block spans would otherwise acquire line breaks.
// Limit interception to selections wholly inside this one plain-text paragraph.
function copySource(event: ClipboardEvent): void {
  const root = event.currentTarget;
  const selection = document.getSelection();
  if (!(root instanceof HTMLElement) || selection?.rangeCount !== 1 ||
      selection.isCollapsed || !event.clipboardData) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;
  const fragment = range.cloneContents();
  fragment.querySelectorAll("[data-kp-hyphen]").forEach((node) => { node.remove(); });
  event.clipboardData.setData("text/plain", fragment.textContent);
  event.preventDefault();
}

function renderLine(line: Line, text: string, family: string, opsz: number, liga: boolean): HTMLElement {
  const span = document.createElement("span");
  span.dataset.kpLine = line.breakKind;
  Object.assign(span.style, lineStyle(line, opsz, liga), {
    display: "block",
    fontFamily: family,
    minHeight: "1lh",
    hyphens: "none",
  });
  // Leave space, soft hyphen and hard-break characters in their source ranges.
  span.textContent = text.slice(line.sourceStart, line.sourceEnd);
  if (line.breakKind === "hyphen" || line.breakKind === "soft-hyphen") {
    const mark = document.createElement("span");
    mark.dataset.kpHyphen = "";
    mark.setAttribute("aria-hidden", "true");
    mark.style.userSelect = "none";
    mark.textContent = "-";
    span.append(mark);
  }
  return span;
}

/** Progressively enhance a plain, horizontal paragraph without requiring React. */
export function enhanceParagraph(element: HTMLElement, options: ParagraphOptions): ParagraphController {
  const original = Array.from(element.childNodes);
  const text = element.textContent;
  const lang = options.lang ?? (element.closest("[lang]")?.getAttribute("lang") ?? "en");
  let status: ParagraphController["status"] = "loading";
  let reason: string | null = null;
  let observer: ResizeObserver | undefined;
  let pending: number | undefined;
  let releaseFont: (() => void) | undefined;
  let releaseFace: (() => void) | undefined;
  let font: Face | undefined;
  let width = 0;
  let rendered: HTMLElement[] | undefined;

  function untouched(): boolean {
    const expected = rendered ?? original;
    return element.childNodes.length === expected.length &&
      expected.every((node, i) => element.childNodes[i] === node) &&
      (rendered !== undefined || element.textContent === text);
  }

  function restore(): void {
    if (rendered && untouched()) element.replaceChildren(...original);
    rendered = undefined;
    element.removeEventListener("copy", copySource);
  }

  function release(): void {
    observer?.disconnect();
    if (pending !== undefined) cancelAnimationFrame(pending);
    releaseFont?.();
    releaseFace?.();
    releaseFace = releaseFont = undefined;
    font = undefined;
  }

  function destroy(): void {
    restore();
    release();
    status = "destroyed";
  }

  function native(why: string): void {
    restore();
    status = "native";
    reason = why;
  }

  function refresh(): void {
    if (!font || status === "destroyed") return;
    if (!untouched() || !element.isConnected) { destroy(); return; }
    const css = getComputedStyle(element);
    width = contentWidth(css);
    if (!(width > 0)) { native("No available width"); return; }
    if (css.writingMode !== "horizontal-tb" || css.direction !== "ltr" ||
        css.fontStyle !== "normal" || css.textTransform !== "none" ||
        css.fontVariantCaps !== "normal" ||
        !["normal", "pre-line"].includes(css.whiteSpace) ||
        (css.wordSpacing !== "normal" && parseFloat(css.wordSpacing) !== 0) ||
        (css.letterSpacing !== "normal" && parseFloat(css.letterSpacing) !== 0) ||
        parseFloat(css.textIndent) !== 0) {
      native("Unsupported paragraph style");
      return;
    }
    const fontSize = parseFloat(css.fontSize);
    const opsz = options.opsz ?? (css.fontOpticalSizing === "none" ? 0 : fontSize);
    const liga = options.liga ?? !/none|no-common-ligatures/.test(css.fontVariantLigatures);
    // HTML source wrapping collapses under white-space: normal. Replace each
    // UTF-16 code unit individually so original offsets stay valid for copy.
    const input = css.whiteSpace === "normal" ? text.replace(/[\r\n\f]/g, " ") : text;
    const lines = layoutWithSharedFont(font.data, {
      text: input, fontSize, fontWeight: parseFloat(css.fontWeight), lineWidth: width,
      lang, dir: "ltr", liga, opsz, hyphenate: options.hyphenate,
      similarityDemerits: options.similarityDemerits, hz: options.hz,
    });
    if (!lines.length || lines.some((line) => line.missingGlyphs || line.overfull)) {
      native("Font coverage or line fit");
      return;
    }
    const family = font.face.family;
    rendered = lines.map((line) => renderLine(line, text, family, opsz, liga));
    element.replaceChildren(...rendered);
    element.addEventListener("copy", copySource);
    status = "enhanced";
    reason = null;
  }

  async function start(): Promise<void> {
    if (!text.trim() || element.childElementCount || element.isContentEditable ||
        typeof ResizeObserver === "undefined" || typeof FontFace === "undefined" ||
        /[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]/u.test(text)) {
      native("Requires plain horizontal text with supported scripts");
      return;
    }
    const asset = acquireFace(options.font);
    releaseFace = asset.release;
    try {
      const [loaded] = await Promise.all([asset.ready, init().then(async () => {
        if (options.hyphenate) await loadHyphenationLangs([lang]);
      })]);
      if (status === "destroyed") return;
      font = loaded;
      releaseFont = retainFont(font.data);
      if (!untouched() || !element.isConnected) { destroy(); return; }
      refresh();
      observer = new ResizeObserver(([entry]) => {
        if (!element.isConnected) destroy();
        else if (pending === undefined && Math.abs(width - entry.contentRect.width) > 0.01) {
          // A reflow changes the observed block height. Commit outside the
          // observer delivery cycle and coalesce consecutive width changes.
          pending = requestAnimationFrame(() => {
            pending = undefined;
            refresh();
          });
        }
      });
      observer.observe(element);
    } catch (error) {
      if (status !== "destroyed") {
        release();
        native(error instanceof Error ? error.message : String(error));
      }
    }
  }

  return {
    ready: start(),
    get status() { return status; },
    get reason() { return reason; },
    refresh, destroy,
  };
}
