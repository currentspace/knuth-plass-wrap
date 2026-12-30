import { acquireFace, contentWidth, type Face } from "./browser-fonts.js";
import { SPACE_SHRINK_RATIO } from "./constants.js";
import { retainedHandle, retainFont } from "./font-pool.js";
import { collectLeaves, clearStyles, copyRich, unsupportedTree, verifyLines } from "./rich-dom.js";
import { layoutRuns, type RichLayoutResult, type TextRun } from "./runs.js";
import { init, isReady } from "./wasm.js";

export interface RichFont {
  family: string;
  source: string | ArrayBuffer;
  weight?: number | readonly [number, number];
  style?: TextRun["fontStyle"];
  stretch?: number | readonly [number, number];
}

export interface RichParagraphOptions {
  /** A single face shared by the root family, including synthesized emphasis. */
  font?: string | ArrayBuffer;
  /** Exact faces take precedence over the root-family shorthand. */
  fonts?: readonly RichFont[];
  lang?: string;
  similarityDemerits?: number;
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

function family(name: string): string {
  return name.split(",")[0].trim().replace(/^["']|["']$/gu, "").toLowerCase();
}

function matches(value: number, bound: RichFont["weight"]): boolean {
  if (bound === undefined) return true;
  return typeof bound === "number" ? value === bound : value >= bound[0] && value <= bound[1];
}

function styleSupported(node: HTMLElement, css: CSSStyleDeclaration, root: boolean) {
  if (css.writingMode !== "horizontal-tb" || css.direction !== "ltr" ||
      css.textTransform !== "none" || css.fontVariantCaps !== "normal" ||
      css.fontVariationSettings !== "normal" || css.fontFeatureSettings !== "normal" ||
      css.fontKerning === "none" || (parseFloat(css.wordSpacing) || parseFloat(css.letterSpacing)) ||
      !["normal", "nowrap"].includes(css.whiteSpace) ||
      ["::before", "::after"].some((pseudo) =>
        !["none", "normal", '""', "''"].includes(getComputedStyle(node, pseudo).content))) return false;
  if (root) return parseFloat(css.textIndent) === 0 && css.whiteSpace === "normal" &&
    ["block", "flow-root", "inline-block", "list-item"].includes(css.display);
  return css.display === "inline" && css.verticalAlign === "baseline" && css.position === "static" &&
    css.cssFloat === "none" && [css.paddingLeft, css.paddingRight, css.marginLeft, css.marginRight,
      css.borderLeftWidth, css.borderRightWidth].every((value) => parseFloat(value) === 0);
}

interface Resolved {
  face: Face;
  style: Omit<TextRun, "id" | "text">;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Enhance an existing HTML paragraph. Always destroy before replacing the paragraph. */
export function enhanceRichParagraph(element: HTMLElement, options: RichParagraphOptions): RichParagraphController {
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
  const shorthand = options.font ? { family: "", source: options.font } : undefined;
  const assets = new Map<RichFont, { ready: Promise<void>; face?: Face; error?: string }>();
  const release: (() => void)[] = [];
  let snapshot: RichStatus = { status: "loading", reason: null, layout: null };
  let tree: ReturnType<typeof collectLeaves> | undefined;
  let observer: ResizeObserver | undefined;
  let mutation: MutationObserver | undefined;
  let pending: number | undefined;
  let lastWidth = 0;

  function update(next: RichStatus) {
    snapshot = next;
    notify?.(next);
  }

  function native(code: RichFallback["code"], message: string) {
    if (tree) clearStyles(tree.leaves);
    update({ status: "native", reason: { code, message }, layout: null });
  }

  function dispose() {
    observer?.disconnect();
    mutation?.disconnect();
    if (pending !== undefined) cancelAnimationFrame(pending);
    if (observer) document.fonts.removeEventListener("loadingdone", schedule);
    root.removeEventListener("copy", copyRich);
    if (tree) {
      clearStyles(tree.leaves);
      tree.restore();
      tree = undefined;
    }
    for (const cleanup of release.splice(0)) cleanup();
    assets.clear();
  }

  function destroy() {
    dispose();
    snapshot = { status: "destroyed", reason: null, layout: null };
  }

  function schedule() {
    pending ??= requestAnimationFrame(() => {
      pending = undefined;
      void refresh();
    });
  }

  function requestFace(entry: RichFont) {
    const existing = assets.get(entry);
    if (existing) return existing;
    const lease = acquireFace(entry.source, entry.style);
    release.push(lease.release);
    const asset: { ready: Promise<void>; face?: Face; error?: string } = {
      ready: lease.ready.then((face) => {
        if (!tree) return;
        release.push(retainFont(face.data));
        asset.face = face;
      }).catch((error: unknown) => { asset.error = errorText(error); }),
    };
    assets.set(entry, asset);
    return asset;
  }

  async function render(): Promise<void> {
    if (!tree || snapshot.status === "destroyed") return;
    if (!root.isConnected) { destroy(); return; }
    const base = getComputedStyle(root);
    const primary = family(base.fontFamily);
    const lang = options.lang ?? root.closest("[lang]")?.getAttribute("lang") ?? "en";
    const width = base.display === "none" ? 0 : contentWidth(base);
    lastWidth = Number.isFinite(width) ? width : 0;
    if (!(width > 0)) { native("no-width", "Waiting for a visible content box"); return; }

    const resolved = new Map<HTMLElement, Resolved>();
    const loading = new Set<Promise<void>>();
    const textParents = new Set(tree.leaves.filter((leaf) => !leaf.break).map((leaf) => leaf.parent));
    for (const parent of tree.parents) {
      const css = parent === root ? base : getComputedStyle(parent);
      if (!styleSupported(parent, css, parent === root)) {
        native("unsupported-style", "Unsupported typography or box on " + parent.localName); return;
      }
      if (!textParents.has(parent)) continue;
      const name = family(css.fontFamily);
      const fontSize = parseFloat(css.fontSize);
      const fontWeight = parseFloat(css.fontWeight);
      const fontStretch = parseFloat(css.getPropertyValue("font-stretch")) || 100;
      const fontStyle = css.fontStyle.startsWith("oblique") ? "oblique" : css.fontStyle as "normal" | "italic";
      const match = fonts.find((entry) => family(entry.family) === name &&
        (entry.style ?? "normal") === fontStyle && matches(fontWeight, entry.weight) && matches(fontStretch, entry.stretch));
      const entry = match ?? (name === primary ? shorthand : undefined);
      if (!entry) {
        native("font-unavailable", "No registered face for " + name + " " + String(fontWeight) + " " + fontStyle);
        return;
      }
      const asset = requestFace(entry);
      if (asset.error !== undefined) { native("font-unavailable", asset.error); return; }
      const face = asset.face;
      if (!face) { loading.add(asset.ready); continue; }
      const localLang = parent.closest<HTMLElement>("[lang]");
      resolved.set(parent, {
        face,
        style: {
          font: retainedHandle(face.data), fontSize, fontWeight, fontStyle, fontStretch,
          lang: localLang && localLang !== root && root.contains(localLang) ? localLang.lang : lang,
          opsz: css.fontOpticalSizing === "none" ? 0 : fontSize,
          liga: !/none|no-common-ligatures/u.test(css.fontVariantLigatures),
          nowrap: css.whiteSpace === "nowrap",
        },
      });
    }
    if (loading.size) {
      clearStyles(tree.leaves);
      update({ status: "loading", layout: null, reason: null });
      await Promise.all(loading);
      // A theme change, resize or unmount can race the downloads. Read
      // current styles again, sharing requests and never applying stale runs.
      return render();
    }
    const leaves = tree.leaves;
    const runs = leaves.map((leaf, i) => {
      const id = String(i);
      if (leaf.break) return { id, break: leaf.break };
      return { id, text: leaf.text, ...requireStyle(resolved, leaf.parent).style };
    });
    const layout = layoutRuns(runs, { lineWidth: width, similarityDemerits: options.similarityDemerits });
    if (layout.lines.some((line) => line.missingGlyphs)) { native("missing-glyph", "Incomplete font coverage"); return; }
    if (!layout.lines.length || layout.lines.some((line) => line.overfull)) { native("overfull", "No layout fits this width"); return; }
    for (const [i, leaf] of leaves.entries()) {
      if (leaf.break) continue;
      const part = layout.fragments[i];
      const line = layout.lines[part.lineIndex];
      const { face, style } = requireStyle(resolved, leaf.parent);
      const selected = line.end === i + 1 && (line.breakKind === "space" || line.breakKind === "soft-hyphen");
      // Fractional advances can round up at each inline boundary. Reserve
      // one layout subpixel per adjusted gap, at most 0.25px per line.
      // Keep the solver's full measure, break choices and compression floor.
      const rounding = Math.min(1 / 60, 0.25 / (line.end - line.start));
      const spacing = part.gapAdjustment === 0 ? 0 :
        Math.max(-SPACE_SHRINK_RATIO * part.gapWidth, part.gapAdjustment - rounding);
      const axes: string[] = [];
      if (style.opsz) axes.push('"opsz" ' + String(style.opsz));
      if (style.fontStyle !== "normal") axes.push('"ital" 1', '"slnt" -12');
      Object.assign(leaf.node.style, {
        whiteSpace: selected ? "normal" : "nowrap",
        fontFamily: face.face.family,
        fontKerning: "normal",
        fontOpticalSizing: "none",
        fontVariationSettings: axes.join(", ") || "normal",
        wordSpacing: String(spacing) + "px",
        hyphens: "manual",
      });
      leaf.node.dataset.kpLineIndex = String(part.lineIndex);
    }
    const mismatch = verifyLines(leaves, layout);
    if (mismatch) { native("geometry", mismatch); return; }
    update({ status: "enhanced", reason: null, layout });
  }

  async function refresh(): Promise<void> {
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
      document.fonts.addEventListener("loadingdone", schedule);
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
