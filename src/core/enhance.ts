import { rtlText, stretchPercent, supportedText } from "./typography.js";
import { acquireFace, contentWidth, type Face } from "./browser-fonts.js";
import { layoutWithSharedFont, retainFont } from "./font-pool.js";
import { dictionaryVersion, loadHyphenationLangs, missingDictionary, subscribeDictionaries } from "./hyphenation.js";
import { lineStyle } from "./line-style.js";
import { init } from "./wasm.js";
import type { LayoutOptions, Line } from "./types.js";

export interface ParagraphOptions {
  /** URL or bytes for a TTF, OTF or WOFF2 font. */
  font: string | ArrayBuffer;
  lang?: string;
  hyphenate?: boolean;
  profile?: LayoutOptions["profile"];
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

// An RTL line can extend past the left edge without increasing scrollWidth.
// Check only this path, after all the lines have been written.
function overflowsRtlLine(span: HTMLElement): boolean {
  const range = document.createRange();
  range.selectNodeContents(span);
  const text = range.getBoundingClientRect();
  const box = span.getBoundingClientRect();
  return text.width > 0 && (text.left < box.left - 0.5 || text.right > box.right + 0.5);
}

/** Progressively enhance a plain, horizontal paragraph without requiring React. */
export function enhanceParagraph(element: HTMLElement, options: ParagraphOptions): ParagraphController {
  const original = Array.from(element.childNodes);
  const text = element.textContent;
  const rtl = rtlText(text);
  const language = () => options.lang ?? element.closest("[lang]")?.getAttribute("lang") ?? "en";
  const automatic = !rtl && !!options.hyphenate;
  let lang = language();
  let version = 0;
  let dictionaryError: string | undefined;
  let status: ParagraphController["status"] = "loading";
  let reason: string | null = null;
  let observer: ResizeObserver | undefined;
  let pending: number | undefined;
  let releaseFont: (() => void) | undefined;
  let unsubscribe: (() => void) | undefined;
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
    unsubscribe?.();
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

  // Keep the font lease on a dictionary failure. A later installation or
  // explicit refresh can then recover without downloading the font again.
  async function requestDictionary(tag: string): Promise<void> {
    try {
      await loadHyphenationLangs([tag]);
    } catch (error) {
      if (tag === lang) dictionaryError = error instanceof Error ? error.message : String(error);
    }
  }

  function refresh(): void {
    dictionaryError = undefined;
    draw();
  }

  function draw(): void {
    if (!font || status === "destroyed") return;
    if (!untouched() || !element.isConnected) { destroy(); return; }
    const css = getComputedStyle(element);
    width = contentWidth(css);
    if (!(width > 0)) { native("No available width"); return; }
    if (css.writingMode !== "horizontal-tb" || css.direction !== (rtl ? "rtl" : "ltr") ||
        css.fontStyle !== "normal" || css.textTransform !== "none" ||
        css.fontVariantCaps !== "normal" ||
        !["normal", "pre-line"].includes(css.whiteSpace) ||
        (css.wordSpacing !== "normal" && parseFloat(css.wordSpacing) !== 0) ||
        (css.letterSpacing !== "normal" && parseFloat(css.letterSpacing) !== 0) ||
        parseFloat(css.textIndent) !== 0) {
      native("Unsupported paragraph style");
      return;
    }
    const current = language();
    if (current !== lang) {
      lang = current;
      dictionaryError = undefined;
    }
    const hyphenate = automatic && css.hyphens !== "none";
    if (automatic) version = dictionaryVersion(lang);
    if (hyphenate && missingDictionary(lang)) {
      native(dictionaryError ?? "Loading dictionary");
      if (dictionaryError === undefined) void requestDictionary(lang).then(schedule);
      return;
    }
    if (css.hyphens === "none" && text.includes("\u00ad")) {
      native("Soft hyphens disabled by CSS");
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
      fontStretch: stretchPercent(css.getPropertyValue("font-stretch")),
      lang, dir: rtl ? "rtl" : "ltr", liga, opsz, hyphenate,
      profile: options.profile, similarityDemerits: options.similarityDemerits, hz: options.hz,
    });
    if (!lines.length || lines.some((line) => line.missingGlyphs || line.overfull)) {
      native("Font coverage or line fit");
      return;
    }
    const family = font.face.family;
    rendered = lines.map((line) => {
      const span = renderLine(line, text, family, opsz, liga);
      span.lang = lang;
      return span;
    });
    element.replaceChildren(...rendered);
    if (rtl && rendered.some(overflowsRtlLine)) {
      native("Rendered RTL line exceeds the available width");
      return;
    }
    element.addEventListener("copy", copySource);
    status = "enhanced";
    reason = null;
  }

  function schedule() {
    if (status === "destroyed") return;
    pending ??= requestAnimationFrame(() => {
      pending = undefined;
      draw();
    });
  }

  async function start(): Promise<void> {
    if (!text.trim() || element.childElementCount || element.isContentEditable ||
        typeof ResizeObserver === "undefined" || typeof FontFace === "undefined" ||
        !supportedText(text) || (rtl && text.includes("\u00ad"))) {
      native("Requires plain horizontal text with supported scripts");
      return;
    }
    const asset = acquireFace(options.font);
    releaseFace = asset.release;
    try {
      const [loaded] = await Promise.all([asset.ready, init().then(async () => {
        if (automatic && status !== "destroyed" && getComputedStyle(element).hyphens !== "none" &&
            missingDictionary(lang)) await requestDictionary(lang);
      })]);
      if (status === "destroyed") return;
      font = loaded;
      releaseFont = retainFont(font.data);
      if (!untouched() || !element.isConnected) { destroy(); return; }
      draw();
      if (automatic) {
        unsubscribe = subscribeDictionaries(() => {
          const next = dictionaryVersion(lang);
          if (version !== next) schedule();
          version = next;
        });
      }
      observer = new ResizeObserver(([entry]) => {
        if (!element.isConnected) destroy();
        else if (Math.abs(width - entry.contentRect.width) > 0.01) schedule();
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
