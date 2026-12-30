import { rtlText, stretchPercent } from "./typography.js";
import { acquireFace, contentWidth, type Face } from "./browser-fonts.js";
import { retainedHandle, retainFont } from "./font-pool.js";
import { dictionaryVersion, missingDictionary, loadHyphenationLangs, subscribeDictionaries } from "./hyphenation.js";
import { collectLeaves, clearStyles, copyRich, unsupportedTree, verifyLines, displayParts, restoreParts, retainMarks } from "./rich-dom.js";
import { browserMeasurements } from "./browser-measure.js";
import { composeRuns, type RichLayoutResult, type RichLayoutOptions, type TextRun } from "./runs.js";
import { init, isReady } from "./wasm.js";

export interface RichFont {
  family: string;
  source: string | ArrayBuffer;
  weight?: number | readonly [number, number];
  style?: TextRun["fontStyle"];
  stretch?: number | readonly [number, number];
}

export interface RichParagraphOptions extends Omit<RichLayoutOptions, "lineWidth"> {
  /** Measure the browser's CSS stack, or shape the registered font files. */
  measurement?: "font" | "browser";
  /** A single face shared by the root family, including synthesized emphasis. */
  font?: string | ArrayBuffer;
  /** Exact faces take precedence over the root-family shorthand. */
  fonts?: readonly RichFont[];
  lang?: string;
}

export interface RichFallback {
  code: "unsupported-content" | "unsupported-style" | "no-width" | "font-unavailable" |
    "missing-glyph" | "overfull" | "geometry" | "layout-error";
  message: string;
}

export type RichStatus =
  | { status: "enhanced"; layout: RichLayoutResult; reason: null }
  | { status: "native"; layout: null; reason: RichFallback }
  | { status: "loading" | "destroyed"; layout: null; reason: null };

export interface RichParagraphController {
  readonly ready: Promise<void>;
  readonly status: RichStatus["status"];
  readonly reason: RichFallback | null;
  readonly layout: RichLayoutResult | null;
  /** Recheck computed styles and wait for any newly selected font files. */
  refresh(): Promise<void>;
  destroy(): void;
}

function families(name: string): string[] {
  // Quoted CSS family names may themselves contain commas.
  return (name.match(/(?:[^,'"\\]|\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')+/gu) ?? [])
    .map((item) => item.trim().replace(/^["']|["']$/gu, "").replace(/\\(.)/gu, "$1").toLowerCase());
}

function matches(value: number, bound: RichFont["weight"]): boolean {
  if (bound === undefined) return true;
  return typeof bound === "number" ? value === bound : value >= bound[0] && value <= bound[1];
}

function styleSupported(node: HTMLElement, css: CSSStyleDeclaration, root: boolean, browser: boolean, direction: string) {
  if (css.writingMode !== "horizontal-tb" || css.direction !== direction ||
      !["normal", "break-word"].includes(css.wordBreak) || css.lineBreak === "anywhere" ||
      css.textTransform !== "none" || (!browser && (css.fontVariantCaps !== "normal" ||
      css.fontVariationSettings !== "normal" || css.fontFeatureSettings !== "normal" ||
      css.fontKerning === "none")) || (parseFloat(css.wordSpacing) || parseFloat(css.letterSpacing)) ||
      !["normal", "nowrap"].includes(css.whiteSpace) ||
      ["::before", "::after"].some((pseudo) =>
        !["none", "normal", '""', "''"].includes(getComputedStyle(node, pseudo).content))) return false;
  if (root) return parseFloat(css.textIndent) === 0 && css.whiteSpace === "normal" &&
    ["block", "flow-root", "inline-block", "list-item"].includes(css.display);
  return css.display === "inline" && css.verticalAlign === "baseline" && css.position === "static" &&
    css.cssFloat === "none" && css.getPropertyValue("box-decoration-break") !== "clone" &&
    parseFloat(css.marginLeft) === 0 && parseFloat(css.marginRight) === 0;
}

interface Resolved {
  face?: Face;
  style: Omit<TextRun, "id" | "text">;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Enhance an existing HTML paragraph. Always destroy before replacing the paragraph. */
export function enhanceRichParagraph(element: HTMLElement, options: RichParagraphOptions = {}): RichParagraphController {
  return attachParagraph(element, options, false);
}

/** React owns its stable unit elements, while the HTML adapter owns text splitting. */
export function attachParagraph(
  root: HTMLElement,
  options: RichParagraphOptions,
  prepared: boolean,
  notify?: (snapshot: RichStatus) => void,
): RichParagraphController {
  const fonts = options.fonts ?? [];
  const useBrowser = options.measurement === "browser" ||
    (options.measurement === undefined && !options.font && !fonts.length);
  const advances = new Map<string, number>();
  const attempted = new Set<string>();
  const shorthand = options.font ? { family: "", source: options.font } : undefined;
  const assets = new Map<RichFont, { ready: Promise<void>; face?: Face; error?: string }>();
  const release = new Set<() => void>();
  let snapshot: RichStatus = { status: "loading", reason: null, layout: null };
  let tree: ReturnType<typeof collectLeaves> | undefined;
  let observer: ResizeObserver | undefined;
  let mutation: MutationObserver | undefined;
  let pending: number | undefined;
  let lastWidth = 0;
  let marksInstalled = false;
  let restoreWrapping: (() => void) | undefined;
  const failedDictionaries = new Set<string>();
  const versions = new Map<string, number>();

  function update(next: RichStatus) {
    snapshot = next;
    notify?.(next);
  }

  function releaseWrapping() {
    restoreWrapping?.();
    restoreWrapping = undefined;
  }

  function native(code: RichFallback["code"], message: string) {
    releaseWrapping();
    if (tree) clearStyles(tree.leaves);
    update({ status: "native", reason: { code, message }, layout: null });
  }

  function dispose() {
    releaseWrapping();
    observer?.disconnect();
    mutation?.disconnect();
    if (pending !== undefined) cancelAnimationFrame(pending);
    if (useBrowser && observer) document.fonts.removeEventListener("loadingdone", fontChange);
    root.removeEventListener("copy", copyRich);
    if (tree) {
      clearStyles(tree.leaves);
      restoreParts(tree.leaves);
      tree.restore();
      tree = undefined;
    }
    for (const cleanup of release) cleanup();
    release.clear();
    assets.clear();
  }

  function destroy() {
    dispose();
    snapshot = { status: "destroyed", reason: null, layout: null };
  }

  function schedule() {
    pending ??= requestAnimationFrame(() => {
      pending = undefined;
      void refreshLayout();
    });
  }

  function fontChange() {
    advances.clear();
    schedule();
  }

  function requestFace(entry: RichFont) {
    const existing = assets.get(entry);
    if (existing) return existing;
    const lease = acquireFace(entry.source, entry.style);
    release.add(lease.release);
    const asset: { ready: Promise<void>; face?: Face; error?: string } = {
      ready: lease.ready.then((face) => {
        if (!tree) return;
        release.add(retainFont(face.data));
        asset.face = face;
      }).catch((error: unknown) => {
        lease.release();
        release.delete(lease.release);
        asset.error = errorText(error);
      }),
    };
    assets.set(entry, asset);
    return asset;
  }

  async function render(): Promise<void> {
    if (!tree || snapshot.status === "destroyed") return;
    if (!root.isConnected) { destroy(); return; }
    const base = getComputedStyle(root);
    const primary = families(base.fontFamily)[0];
    const browser = useBrowser ? browserMeasurements(advances, !!options.opticalMargin) : undefined;
    const rtl = base.direction === "rtl";
    if (rtl !== rtlText(root.textContent)) {
      native("unsupported-content", "RTL requires a single-direction paragraph with matching direction"); return;
    }
    const lang = options.lang ?? root.closest("[lang]")?.getAttribute("lang") ?? "en";
    const width = base.display === "none" ? 0 : contentWidth(base);
    lastWidth = Number.isFinite(width) ? width : 0;
    if (!(width > 0)) { native("no-width", "Waiting for a visible content box"); return; }

    const resolved = new Map<HTMLElement, Resolved>();
    const loading = new Set<Promise<void>>();
    const requested = new Set<string>();
    versions.clear();
    const textParents = new Set(tree.leaves.filter((leaf) => !leaf.break).map((leaf) => leaf.parent));
    for (const leaf of tree.leaves) { leaf.leading = 0; leaf.trailing = 0; }
    for (const parent of tree.parents) {
      const css = parent === root ? base : getComputedStyle(parent);
      if (!styleSupported(parent, css, parent === root, useBrowser, base.direction)) {
        native("unsupported-style", "Unsupported typography or box on " + parent.localName); return;
      }
      if (parent !== root) {
        const start = parseFloat(css.paddingInlineStart) + parseFloat(css.borderInlineStartWidth);
        const end = parseFloat(css.paddingInlineEnd) + parseFloat(css.borderInlineEndWidth);
        if (start || end) {
          const children = tree.leaves.filter((leaf) => parent.contains(leaf.node));
          const first = children[0];
          const last = children[children.length - 1];
          if (!children.length || first.break || last.break || /^\s|\s$/u.test(parent.textContent)) {
            native("unsupported-style", "Inline padding requires text at both edges"); return;
          }
          first.leading = (first.leading ?? 0) + start;
          last.trailing = (last.trailing ?? 0) + end;
        }
      }
      if (!textParents.has(parent)) continue;
      const names = families(css.fontFamily);
      const fontSize = parseFloat(css.fontSize);
      const fontWeight = parseFloat(css.fontWeight);
      const fontStretch = stretchPercent(css.getPropertyValue("font-stretch"));
      const fontStyle = css.fontStyle.startsWith("oblique") ? "oblique" : css.fontStyle as "normal" | "italic";
      const localLang = parent.closest<HTMLElement>("[lang]");
      const language = localLang && localLang !== root && root.contains(localLang) ? localLang.lang : lang;
      // Start dictionary and file loads together, once per language.
      const hyphenate = !rtl && !!options.hyphenate && css.hyphens !== "none" && css.whiteSpace !== "nowrap";
      const key = hyphenate && missingDictionary(language);
      if (hyphenate && (!key || failedDictionaries.has(key))) versions.set(language, dictionaryVersion(language));
      if (key && !failedDictionaries.has(key) && !requested.has(key)) {
        requested.add(key);
        // Missing dictionaries leave authored opportunities available.
        loading.add(loadHyphenationLangs([key]).catch(() => { failedDictionaries.add(key); }));
      }
      let face: Face | undefined;
      let handle: number;
      if (browser) {
        const descriptor = [css.fontStyle, css.fontWeight, css.fontSize, css.fontFamily].join(" ");
        const key = descriptor + "\n" + parent.textContent;
        if (!attempted.has(key)) {
          attempted.add(key);
          // Ask for the actual characters so unicode-range subsets load.
          // When a web font fails, measure the browser’s selected fallback.
          loading.add(document.fonts.load(descriptor, parent.textContent).then(() => undefined, () => undefined));
        }
        handle = browser.register(css, language);
      } else {
        let failed: string | undefined;
        let waiting = false;
        for (const name of names) {
          const match = fonts.find((entry) => entry.family.trim().replace(/^["']|["']$/gu, "").toLowerCase() === name &&
            (entry.style ?? "normal") === fontStyle && matches(fontWeight, entry.weight) && matches(fontStretch, entry.stretch));
          const entry = match ?? (name === primary ? shorthand : undefined);
          if (!entry) continue;
          const asset = requestFace(entry);
          if (asset.error !== undefined) { failed = asset.error; continue; }
          if (!asset.face) { loading.add(asset.ready); waiting = true; break; }
          face = asset.face;
          break;
        }
        if (waiting) continue;
        if (!face) {
          native("font-unavailable", failed ?? "No registered face for " + css.fontFamily); return;
        }
        handle = retainedHandle(face.data);
      }
      resolved.set(parent, {
        face,
        style: {
          font: handle, fontSize, fontWeight, fontStyle, fontStretch,
          lang: language, hyphenate, softHyphens: !rtl && css.hyphens !== "none",
          opsz: css.fontOpticalSizing === "none" ? 0 : fontSize,
          liga: !/none|no-common-ligatures/u.test(css.fontVariantLigatures),
          nowrap: css.whiteSpace === "nowrap",
        },
      });
    }
    if (loading.size) {
      releaseWrapping();
      clearStyles(tree.leaves);
      update({ status: "loading", layout: null, reason: null });
      await Promise.all(loading);
      // A theme change, resize or unmount can race the downloads. Read
      // current styles again, sharing requests and never applying stale runs.
      return render();
    }
    const runs = tree.leaves.map((leaf, i) => {
      const id = String(i);
      if (leaf.break) return { id, break: leaf.break };
      return { id, text: leaf.text, inlineStart: leaf.leading, inlineEnd: leaf.trailing, ...requireStyle(resolved, leaf.parent).style };
    });
    const emergencyWrap = base.overflowWrap;
    const layout = composeRuns(runs, { ...options, lineWidth: width,
      tracking: rtl ? 0 : options.tracking, hz: browser ? undefined : options.hz,
    }, browser?.measure);
    if (layout.lines.some((line) => line.missingGlyphs)) { native("missing-glyph", "Incomplete font coverage"); return; }
    if (!layout.lines.length || layout.lines.some((line) => line.overfull)) { native("overfull", "No layout fits this width"); return; }
    if (!marksInstalled && (layout.fragments.length > tree.leaves.length || layout.breaks.some((b) => b.syntheticHyphen))) {
      release.add(retainMarks(root));
      marksInstalled = true;
    }
    const leaves = displayParts(tree.leaves, layout);
    mutation?.takeRecords();
    // WebKit can still split Hangul between adjacent nowrap spans.
    // Suppress implicit CJK breaks, leaving the solver's explicit wbr
    // markers and selected spaces available to the line breaker.
    const wordBreak = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u.test(root.textContent)
      ? "keep-all" : "normal";
    for (const leaf of tree.leaves) {
      if (leaf.parts) leaf.node.style.wordBreak = wordBreak;
    }
    const margins = new Map<number, { start: number; end: number }>();
    if (options.opticalMargin) {
      for (const line of layout.lines) {
        let first = line.start;
        let last = line.end - 1;
        while (first <= last && !leaves[first].text.trim()) first++;
        while (last >= first && !leaves[last].text.trim()) last--;
        if (first > last) continue;
        margins.set(first, { start: line.opticalStart, end: 0 });
        margins.set(last, { start: last === first ? line.opticalStart : 0, end: line.opticalEnd });
      }
    }
    // Rounding can accumulate at optical edges and across a split
    // word, as well as at variable-axis coordinates. Spread the
    // subpixel reserve over retained spaces only.
    const reserves = layout.lines.map((line, index) => {
      if (line.breakKind === "end" || line.breakKind === "hard") return 0;
      const continuation = index > 0 && layout.breaks[index - 1].syntheticHyphen;
      const fineAdjustments = browser ? options.hyphenate : options.hz;
      if (!fineAdjustments && !continuation && !line.opticalStart && !line.opticalEnd) return 0;
      const gaps = layout.fragments.slice(line.start, line.end).filter((part) => part.gapWidth);
      return gaps.length ? Math.min(0.45 / gaps.length, 0.25) : 0;
    });
    for (const [i, leaf] of leaves.entries()) {
      if (leaf.break) continue;
      const part = layout.fragments[i];
      const line = layout.lines[part.lineIndex];
      const { face, style } = requireStyle(resolved, leaf.parent);
      const selected = line.end === i + 1 && line.breakKind === "space";
      const unicode = line.end === i + 1 && line.breakKind === "unicode";
      if (leaf.soft) leaf.soft.hidden = true;
      if (leaf.marker) {
        const show = line.end === i + 1 && layout.breaks[part.lineIndex].syntheticHyphen;
        leaf.node.toggleAttribute("data-kp-auto", show);
        leaf.marker.style.display = show || unicode ? "inline" : "none";
      }
      // Fractional advances can round up at each inline boundary. Reserve
      // one layout subpixel per adjusted gap, at most 0.25px per line.
      // Keep the solver's full measure, break choices and compression floor.
      const rounding = Math.min(1 / 60, 0.25 / (line.end - line.start));
      const gap = part.gapWidth;
      const spacing = part.gapAdjustment === 0 ? 0 :
        Math.max(part.minGapWidth - gap, part.gapAdjustment - (reserves[part.lineIndex] || rounding));
      // A TeX line with just one word can have no expandable glue.
      // Make its discarded separator occupy the remaining measure until
      // the browser wraps it, so a following short word cannot slip back.
      const unused = selected ? width + line.opticalStart + line.opticalEnd - line.naturalWidth - line.adjustment : 0;
      const axes: string[] = [];
      if (style.opsz) axes.push('"opsz" ' + String(style.opsz));
      if (style.fontStyle !== "normal") axes.push('"ital" 1', '"slnt" -12');
      // An explicit 100 is needed only to override a non-normal inherited stretch.
      if (part.fontStretch !== 100 || style.fontStretch !== 100) axes.push('"wdth" ' + String(part.fontStretch));
      const margin = margins.get(i);
      // Chromium can wrap before it accounts for a negative end margin
      // on a nested syllable. Deduct the protrusion before the text and
      // move its paint back, using logical coordinates in both directions.
      const offset = margin?.end ?? 0;
      const start = (margin?.start ?? 0) + offset;
      const end = Math.max(0, part.interCharacterSpacing - rounding);
      Object.assign(leaf.node.style, {
        whiteSpace: selected ? "normal" : "nowrap",
        // Native emergency breaks can otherwise split a selected word
        // before its hanging punctuation. Fallback restores authored CSS.
        overflowWrap: "normal",
        wordBreak,
        marginInlineStart: start ? String(-start) + "px" : "",
        position: offset ? "relative" : "",
        insetInlineStart: offset ? String(offset) + "px" : "",
        marginInlineEnd: end ? String(end) + "px" : "",
        fontFamily: face?.face.family ?? "",
        // File shaping uses fractional advances. Hinted Linux glyphs can
        // otherwise round to whole pixels, especially in monospace runs.
        textRendering: browser ? "" : "geometricPrecision",
        fontKerning: browser ? "" : "normal",
        letterSpacing: line.tracking ? String(line.tracking) + "em" : "normal",
        fontOpticalSizing: browser ? "" : "none",
        fontVariationSettings: browser ? "" : axes.join(", ") || "normal",
        wordSpacing: String(unused > 1 ? unused : spacing) + "px",
        hyphens: "none",
      });
      leaf.node.dataset.kpLineIndex = String(part.lineIndex);
    }
    // WebKit also consults the containing block for emergency breaks
    // between spans. Only take over while the fitted paragraph is active.
    if (emergencyWrap && emergencyWrap !== "normal" && root.style.overflowWrap !== "normal") {
      const previous = root.style.overflowWrap;
      const priority = root.style.getPropertyPriority("overflow-wrap");
      root.style.overflowWrap = "normal";
      restoreWrapping = () => {
        if (root.style.overflowWrap === "normal") root.style.setProperty("overflow-wrap", previous, priority);
      };
    }
    const mismatch = verifyLines(leaves, layout);
    if (mismatch) { native("geometry", mismatch); return; }
    update({ status: "enhanced", reason: null, layout });
  }

  function refresh(): Promise<void> {
    // Explicit refresh retries transient failures. Resize and font events
    // must not turn a missing file into a continuous stream of requests.
    failedDictionaries.clear();
    for (const [entry, asset] of assets) if (asset.error !== undefined) assets.delete(entry);
    return refreshLayout();
  }

  async function refreshLayout(): Promise<void> {
    try { await render(); }
    catch (error) { native("layout-error", errorText(error)); }
  }

  async function start() {
    if (unsupportedTree(root) || typeof ResizeObserver === "undefined" || typeof FontFace === "undefined" ||
        (!prepared && root.querySelector("[data-kp-unit]"))) {
      native("unsupported-content", "Requires supported horizontal inline text"); return;
    }
    if (prepared) root.addEventListener("copy", copyRich);
    try {
      if (!isReady()) await init();
      if (snapshot.status === "destroyed") return;
      if (!root.isConnected) { destroy(); return; }
      if (unsupportedTree(root)) {
        dispose();
        native("unsupported-content", "Content changed while loading"); return;
      }
      tree = collectLeaves(root, prepared);
      root.addEventListener("copy", copyRich);
      if (useBrowser) document.fonts.addEventListener("loadingdone", fontChange);
      if (options.hyphenate) {
        release.add(subscribeDictionaries(() => {
          for (const [tag, version] of versions) {
            if (dictionaryVersion(tag) !== version) { schedule(); break; }
          }
        }));
      }
      observer = new ResizeObserver(([entry]) => {
        if (Math.abs(entry.contentRect.width - lastWidth) > 0.01) schedule();
      });
      observer.observe(root);
      if (!prepared) {
        mutation = new MutationObserver(() => {
          dispose();
          native("unsupported-content", "Source edited. Reattach to lay out the new content.");
        });
        mutation.observe(root, { subtree: true, childList: true, characterData: true });
      }
      await refresh();
    } catch (error) {
      if (snapshot.status !== "destroyed") {
        dispose();
        native("layout-error", errorText(error));
      }
    }
  }
  return {
    ready: start(),
    get status() { return snapshot.status; },
    get reason() { return snapshot.reason; },
    get layout() { return snapshot.layout; },
    refresh, destroy,
  };
}

function requireStyle(styles: Map<HTMLElement, Resolved>, parent: HTMLElement): Resolved {
  const value = styles.get(parent);
  if (!value) throw new Error("Missing style for text run");
  return value;
}
