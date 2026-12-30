import { keyedLines } from "../lib/keyed-lines";
import {
  use,
  useMemo,
  useCallback,
  useState,
  useDeferredValue,
  type ReactNode,
  type CSSProperties,
} from "react";
import type { HzLine } from "../core/types";
import { SIMILAR_DEM } from "../core/constants";
import { layoutWithSharedFont } from "../core/font-pool";
import { lineStyle } from "../core/line-style";
import { useEngine } from "../hooks/useEngine";
import { useLayoutFont } from "../hooks/useLayoutFont";
import { detectWdthSupport } from "../lib/measure";
import { prepareFontBinary } from "../lib/resolve-font-binary";
import type { WdthRange } from "../lib/types";
import { Card } from "./Card";

function intersectWdthRanges(
  provided: WdthRange | null | undefined,
  rendered: WdthRange | null,
): WdthRange | null {
  if (!provided) return rendered;
  if (!rendered) return null;

  const min = Math.max(provided.min, rendered.min);
  const max = Math.min(provided.max, rendered.max);
  if (min >= 100 && max <= 100) return null;
  return { min, max };
}

export interface KPHarfrustCardProps {
  text: string;
  width: number;
  fontBinary: ArrayBuffer;
  fontBinaryMap?: Record<number, ArrayBuffer>;
  fontFamily: string;
  fontSize: number;
  fontWeight?: number;
  fontStyle?: "normal" | "italic" | "oblique";
  lineHeight?: number;
  color?: string;
  opticalSizing?: "auto" | "none" | number;
  liga?: boolean;
  hyphenate?: boolean;
  similarity?: boolean;
  wdthRange?: WdthRange | null;
  sourceUrl?: string;
  className?: string;
  style?: CSSProperties;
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

export function KPHarfrustCard({
  text,
  width,
  fontBinary,
  fontBinaryMap,
  fontFamily,
  fontSize,
  fontWeight = 400,
  fontStyle = "normal",
  lineHeight,
  color = "#2a2623",
  opticalSizing = "auto",
  liga = true,
  hyphenate = false,
  similarity = true,
  wdthRange,
  sourceUrl,
  className,
  style: containerStyle,
}: KPHarfrustCardProps): ReactNode {
  const deferredWidth = useDeferredValue(width);
  const simDem = similarity ? SIMILAR_DEM : 0;
  const lh = lineHeight ?? Math.round(fontSize * 1.6);

  let wasmOpsz: number;
  if (opticalSizing === "auto") wasmOpsz = fontSize;
  else if (opticalSizing === "none") wasmOpsz = 0;
  else wasmOpsz = opticalSizing;

  let wasmItal = 0;
  if (fontStyle === "italic" || fontStyle === "oblique") wasmItal = 12;

  const effectiveBinary = useMemo(() => {
    if (fontBinaryMap) {
      const w = closestWeight(fontBinaryMap, fontWeight);
      return fontBinaryMap[w];
    }
    return fontBinary;
  }, [fontBinary, fontBinaryMap, fontWeight]);

  const engine = useEngine(hyphenate && effectiveBinary.byteLength > 0, "en");
  const registration = effectiveBinary.byteLength ? prepareFontBinary(fontFamily, effectiveBinary) : null;
  if (registration) use(registration.ready);
  const failure = engine.error ?? registration?.error;
  useLayoutFont(failure ? null : effectiveBinary);
  const scopedFamily = registration ? `"${registration.name}", ${fontFamily}` : fontFamily;
  const [renderedRange, setRenderedRange] = useState<WdthRange | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (!element || failure || !registration) return;
    // Probe the browser's response only once the face is actually installed.
    const release = registration.retain();
    setRenderedRange(detectWdthSupport(`${fontSize}px ${scopedFamily}`, liga));
    return release;
  }, [failure, registration, fontSize, scopedFamily, liga]);
  const effectiveWdthRange = useMemo(
    () => intersectWdthRanges(wdthRange, renderedRange), [wdthRange, renderedRange],
  );

  const lines = useMemo(() => {
    if (failure || effectiveBinary.byteLength === 0) return [] as HzLine[];
    return layoutWithSharedFont(effectiveBinary, {
      text,
      fontSize,
      lineWidth: deferredWidth,
      fontWeight,
      liga,
      opsz: wasmOpsz,
      ital: wasmItal,
      hyphenate,
      similarityDemerits: simDem,
      lang: engine.lang,
      dir: "auto",
      writingMode: "horizontal-tb",
      hz: effectiveWdthRange ?? undefined,
    }) as HzLine[];
  }, [
    text,
    fontSize,
    deferredWidth,
    failure,
    engine,
    hyphenate,
    simDem,
    effectiveBinary,
    effectiveWdthRange,
    liga,
    fontWeight,
    wasmOpsz,
    wasmItal,
  ]);

  const hasHz = effectiveWdthRange && lines.some((l) => l.wdth !== 100);
  const note = `${lines.length} lines${hasHz ? " · Hz" : ""}`;

  return (
    <Card label="Knuth–Plass — Harfrust" accent="#1a6b5a" note={note} sourceUrl={sourceUrl}>
      <div ref={attach} className={className} style={{ width: deferredWidth, ...containerStyle }}>
        {failure || !lines.length ? text : keyedLines(lines).map(({ line, key }) => (
          <div key={key} style={{
            ...lineStyle(line, wasmOpsz, liga, wasmItal), width: deferredWidth, height: lh,
            fontFamily: scopedFamily, fontSize, fontWeight, fontStyle, color, lineHeight: `${lh}px`,
          }}>
            {line.text}
          </div>
        ))}
      </div>
    </Card>
  );
}
