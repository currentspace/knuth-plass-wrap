import { keyedLines } from "../lib/keyed-lines.js";
import {
  use,
  useMemo,
  useCallback,
  useState,
  useDeferredValue,
  type ReactNode,
  type CSSProperties,
} from "react";
import { init } from "../core/wasm.js";
import { layoutWithSharedFont } from "../core/font-pool.js";
import { useLayoutFont } from "../hooks/useLayoutFont.js";
import { lineStyle } from "../core/line-style.js";
import { SIMILAR_DEM } from "../core/constants.js";
import {
  registerFontBinary,
  registerFontBinaryMap,
} from "../lib/resolve-font-binary.js";
import { ensureRawFont } from "../lib/decode-woff2.js";
import { loadHyphenationLangs } from "../core/hyphenation.js";

// Suspend on a stable promise, but keep the source visible after a failed
// asset load even when the caller has no separate error boundary.
function recover<T>(resource: Promise<T>): Promise<T | Error> {
  return resource.catch((cause: unknown) => cause instanceof Error ? cause : new Error(String(cause)));
}
const fontCache = new Map<string, Promise<ArrayBuffer | Error>>();
const fontMapCache = new WeakMap<
  Record<number, ArrayBuffer>,
  ReturnType<typeof registerFontBinaryMap>
>();

// React discards useMemo values when the first render suspends. Reuse the
// registration and its promise across retries, just as for individual fonts.
function registerFontMap(fonts: Record<number, ArrayBuffer>) {
  let registration = fontMapCache.get(fonts);
  if (!registration) {
    const entries = Object.entries(fonts).map(([weight, binary]) => ({
      binary,
      weight: Number(weight),
    }));
    registration = registerFontBinaryMap("KPFont", entries);
    fontMapCache.set(fonts, registration);
  }
  return registration;
}

function fetchFont(url: string): Promise<ArrayBuffer | Error> {
  let p = fontCache.get(url);
  if (!p) {
    p = recover(fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`Failed to load font (${r.status})`);
        return r.arrayBuffer();
      })
      .then((buf) => ensureRawFont(buf)));
    fontCache.set(url, p);
  }
  return p;
}

let _initPromise: Promise<null | Error> | null = null;
function ensureWasmInit(): Promise<null | Error> {
  _initPromise ??= recover(init().then(() => null));
  return _initPromise;
}

const _hyphenCache = new Map<string, Promise<null | Error>>();
function ensureHyphenationData(lang: string): Promise<null | Error> {
  let p = _hyphenCache.get(lang);
  if (!p) {
    p = recover(loadHyphenationLangs([lang]).then(() => null));
    _hyphenCache.set(lang, p);
  }
  return p;
}

export interface KnuthPlassWrapProps {
  /** The paragraph text to lay out. */
  text: string;
  /** Raw TTF/OTF font binary (variable font — covers all weights). */
  fontData?: ArrayBuffer;
  /** URL to a TTF, OTF or WOFF2 font file. Fetched and cached automatically. */
  fontUrl?: string;
  /** Map of weight → font binary for static font families.
   *  Keys are CSS font-weight values (e.g. 400, 700).
   *  The component picks the closest match for the requested fontWeight. */
  fontDataMap?: Record<number, ArrayBuffer>;
  /** Font size in CSS pixels. */
  fontSize: number;
  /** Target width in CSS pixels. Omit to follow the container content box. */
  lineWidth?: number;
  /** CSS font-family for rendering. Only needed when NOT using scoped font
   *  registration (i.e. when you manage @font-face yourself). */
  fontFamily?: string;
  /** CSS font-weight. Also passed to HarfBuzz for variable font shaping. Default: 400. */
  fontWeight?: number;
  /** CSS font-style. Default: "normal". */
  fontStyle?: string;
  /** CSS font-stretch or wdth value. Default: "100%". */
  fontStretch?: string;
  /** Line height multiplier. Default: 1.6. */
  lineHeight?: number;
  /** Text color. Default: "#2a2623". */
  color?: string;
  /** Enable standard ligatures. Default: true. */
  liga?: boolean;
  /** Optical sizing: "auto" (default), "none", or an explicit opsz value. */
  opticalSizing?: "auto" | "none" | number;
  /** Enable automatic hyphenation. Default: false. */
  hyphenate?: boolean;
  /** TeX line scoring or web defaults. */
  profile?: "web" | "tex";
  /** Language tag for shaping and hyphenation (e.g. `"en-US"`, `"de"`).
   *  Regional tags fall back to their primary language dictionary. Default: `"en"`. */
  lang?: string;
  /** Text direction metadata. Default: "auto". */
  dir?: "auto" | "ltr" | "rtl";
  /** CSS writing-mode metadata. KP optimization is horizontal-width based. */
  writingMode?: "horizontal-tb" | "vertical-rl" | "vertical-lr";
  /** Enable similarity demerits. Defaults to true in the web profile. */
  similarity?: boolean;
  /** Hz justification wdth axis range. */
  hz?: { min: number; max: number };
  /** Additional CSS class name on the outer container. */
  className?: string;
  /** Additional inline styles on the outer container. */
  style?: CSSProperties;
  /** Replacement for source text when layout or an asset is unavailable. */
  fallback?: ReactNode;
}

function closestWeight(
  map: Record<number, ArrayBuffer>,
  target: number,
): number {
  const weights = Object.keys(map).map(Number);
  let best = weights[0];
  let bestDist = Math.abs(best - target);
  for (let i = 1; i < weights.length; i++) {
    const dist = Math.abs(weights[i] - target);
    if (dist < bestDist) {
      best = weights[i];
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Renders a paragraph of text using Knuth-Plass optimal line breaking
 * with HarfBuzz-accurate measurement via WASM.
 *
 * Must be wrapped in a `<Suspense>` boundary — suspends while WASM
 * initialises and (when using `fontUrl`) while the font binary loads.
 */
export function KnuthPlassWrap({
  text,
  fontData: fontDataProp,
  fontUrl,
  fontDataMap,
  fontSize,
  lineWidth,
  fontFamily,
  fontWeight = 400,
  fontStyle = "normal",
  fontStretch = "100%",
  lineHeight: lineHeightMult = 1.6,
  color = "#2a2623",
  liga = true,
  opticalSizing = "auto",
  profile = "web",
  hyphenate = false,
  lang = "en",
  dir = "auto",
  writingMode = "horizontal-tb",
  similarity = profile !== "tex",
  hz,
  className,
  style,
  fallback,
}: KnuthPlassWrapProps): ReactNode {
  const wasmError = use(ensureWasmInit());
  const dictionaryError = hyphenate && !wasmError ? use(ensureHyphenationData(lang)) : undefined;

  const fetched = fontUrl && !fontDataProp ? use(fetchFont(fontUrl)) : null;
  const fetchedData = fetched instanceof Error ? null : fetched;
  const numericWeight = fontWeight;

  const fontData = useMemo(() => {
    if (fontDataProp) return fontDataProp;
    if (fetchedData) return fetchedData;
    if (fontDataMap) {
      const w = closestWeight(fontDataMap, numericWeight);
      return fontDataMap[w];
    }
    return null;
  }, [fontDataProp, fetchedData, fontDataMap, numericWeight]);

  let registration;
  if (!fontFamily && fontData) {
    registration = fontDataMap
      ? registerFontMap(fontDataMap)
      : registerFontBinary("KPFont", fontData);
    if (typeof document !== "undefined") use(registration.ready);
  }
  const effectiveFamily = fontFamily ?? registration?.name;

  const failure = wasmError ?? dictionaryError ?? registration?.error ?? (fetched instanceof Error ? fetched : null);
  useLayoutFont(failure ? null : fontData);
  const [availableWidth, setAvailableWidth] = useState(0);
  const observe = useCallback((element: HTMLDivElement | null) => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      setAvailableWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const deferredLineWidth = useDeferredValue(lineWidth ?? availableWidth);
  const automaticSize = opticalSizing === "auto" ? fontSize : 0;
  const wasmOpsz = typeof opticalSizing === "number" ? opticalSizing : automaticSize;
  const wasmItal = fontStyle === "italic" || fontStyle === "oblique" ? 12 : 0;

  const lines = useMemo(() => {
    if (failure || !fontData || deferredLineWidth <= 0 || writingMode !== "horizontal-tb") return [];
    try {
      return layoutWithSharedFont(fontData, {
        text,
        fontSize,
        lineWidth: deferredLineWidth,
        fontWeight: numericWeight,
        liga,
        opsz: wasmOpsz,
        ital: wasmItal,
        profile,
        hyphenate,
        lang,
        dir,
        writingMode,
        similarityDemerits: similarity ? SIMILAR_DEM : 0,
        hz,
      });
    } catch {
      return [];
    }
  }, [
    failure,
    fontData,
    text,
    fontSize,
    deferredLineWidth,
    numericWeight,
    liga,
    wasmOpsz,
    wasmItal,
    profile,
    hyphenate,
    lang,
    dir,
    writingMode,
    similarity,
    hz,
  ]);

  const lh = Math.round(fontSize * lineHeightMult);

  const typography = {
    fontFamily: effectiveFamily,
    fontSize,
    fontWeight: numericWeight,
    fontStyle,
    fontStretch,
    lineHeight: `${lh}px`,
    color,
    writingMode,
  };
  const nativeLayout = !lines.length || lines.some((line) => line.overfull || line.missingGlyphs);

  return (
    <div
      data-kp-status={nativeLayout ? "native" : "enhanced"}
      data-kp-message={failure?.message}
      className={className}
      style={style}
      lang={lang}
      dir={dir}
      ref={lineWidth === undefined ? observe : undefined}
    >
      {nativeLayout ? (fallback ?? (
        <div style={{ ...typography, width: lineWidth, whiteSpace: "pre-line", overflowWrap: "anywhere" }}>
          {text}
        </div>
      )) : keyedLines(lines).map(({ line, key }) => (
        <div
          key={key}
          data-kp-break={line.breakKind}
          style={{
            ...typography,
            ...lineStyle(line, wasmOpsz, liga),
            width: deferredLineWidth,
            minHeight: lh,
          }}
        >
          {line.text}
        </div>
      ))}
    </div>
  );
}
