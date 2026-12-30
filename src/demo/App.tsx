import { KnuthPlassParagraph } from "../react/KnuthPlassParagraph";
import { keyedLines } from "../lib/keyed-lines";
import { version as justifVersion } from "justif/package.json";
import {
  Suspense,
  use,
  useReducer,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
} from "react";
import { init } from "../core/wasm";
import { lineStyle } from "../core/line-style";
import { layoutWithSharedFont } from "../core/font-pool";
import { useLayoutFont } from "../hooks/useLayoutFont";
import { hasHyphenationData, loadHyphenationData } from "../core/hyphenation";
import type { HzLine, Line } from "../core/types";
import {
  COMPARISON_CASES,
  COMPARISON_FONTS,
  COMPARISON_ROWS,
  type ComparisonCase,
  type ComparisonFont,
} from "./comparison-data";
import {
  EMPTY_METRICS,
  metricEqual,
  type LayoutMetrics,
} from "./layout-analysis";
import {
  useLayoutMeasurement,
  type MetricAction,
} from "../hooks/useLayoutMeasurement";
import { useJustifParagraph } from "../hooks/useJustifParagraph";
import "./comparison.css";

const LOCAL_REPO = "https://github.com/currentspace/knuth-plass-wrap";
const JUSTIF_REPO = "https://github.com/lyallcooper/justif";
const JUSTIF_RELEASE = `https://www.npmjs.com/package/justif/v/${justifVersion}`;
const HN_THREAD = "https://news.ycombinator.com/item?id=48946738";
const EN_HYPHENATION_URL = new URL(
  "../../crates/hypher-dynamic/tries/en.bin",
  import.meta.url,
).href;

type Profile = "controlled" | "product";
type EngineKey = "local" | "justif";

const fontLoadCache = new Map<string, Promise<void>>();
const engineFontCache = new Map<string, Promise<ArrayBuffer>>();
const localLayoutCache = new Map<string, Promise<LocalLayoutResult>>();
let engineReadyPromise: Promise<void> | null = null;

interface LocalLayoutResult {
  lines: Line[] | HzLine[];
  elapsedMs: number;
  error: string | null;
}

function ensureCssFont(font: ComparisonFont): Promise<void> {
  let promise = fontLoadCache.get(font.id);
  if (!promise) {
    promise = document.fonts
      .load(`${font.weight} ${font.size}px "${font.family}"`)
      .then(() => document.fonts.ready)
      .then(() => undefined);
    fontLoadCache.set(font.id, promise);
  }
  return promise;
}

function ensureEngineReady(): Promise<void> {
  engineReadyPromise ??= (async () => {
    await init();
    if (!hasHyphenationData("en")) {
      const response = await fetch(EN_HYPHENATION_URL);
      if (!response.ok) {
        throw new Error(`English hyphenation data failed: ${response.status}`);
      }
      loadHyphenationData("en", await response.arrayBuffer());
    }
  })();
  return engineReadyPromise;
}

function ensureEngineFont(font: ComparisonFont): Promise<ArrayBuffer> {
  let promise = engineFontCache.get(font.id);
  if (!promise) {
    promise = Promise.all([
      ensureEngineReady(),
      ensureCssFont(font),
      fetch(font.fileUrl).then((response) => {
        if (!response.ok) {
          throw new Error(`Font failed: ${font.fileLabel} (${response.status})`);
        }
        return response.arrayBuffer();
      }),
    ]).then(([, , binary]) => binary);
    engineFontCache.set(font.id, promise);
  }
  return promise;
}

function ensureLocalLayout(
  fontData: ArrayBuffer,
  font: ComparisonFont,
  text: string,
  width: number,
  fontSize: number,
  hyphenate: boolean,
  profile: Profile,
  signature: string,
): Promise<LocalLayoutResult> {
  let promise = localLayoutCache.get(signature);
  if (!promise) {
    promise = Promise.resolve().then(() => {
      const started = performance.now();
      try {
        const lines = layoutWithSharedFont(fontData, {
          text,
          fontSize,
          lineWidth: width,
          fontWeight: font.weight,
          liga: true,
          opsz: fontSize,
          hyphenate,
          lang: "en",
          similarityDemerits: profile === "product" ? 2000 : 0,
          hz:
            profile === "product" && font.hasWidthAxis
              ? font.hzRange
              : undefined,
        });
        return {
          lines,
          elapsedMs: performance.now() - started,
          error: null,
        };
      } catch (error) {
        return {
          lines: [],
          elapsedMs: performance.now() - started,
          error: error instanceof Error ? error.message : "Layout failed",
        };
      }
    });
    if (localLayoutCache.size >= 32) {
      const oldest = localLayoutCache.keys().next();
      if (!oldest.done) localLayoutCache.delete(oldest.value);
    }
    localLayoutCache.set(signature, promise);
  }
  return promise;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatPx(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)} px`;
}

function formatPercent(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)}%`;
}

function LocalOutput({
  font,
  text,
  width,
  fontSize,
  hyphenate,
  profile,
  signature,
  dispatch,
}: {
  font: ComparisonFont;
  text: string;
  width: number;
  fontSize: number;
  hyphenate: boolean;
  profile: Profile;
  signature: string;
  dispatch: Dispatch<MetricAction>;
}): ReactNode {
  const fontData = use(ensureEngineFont(font));
  useLayoutFont(fontData);
  const outputRef = useRef<HTMLDivElement>(null);
  const lineHeight = Math.round(fontSize * 1.55);
  const layout = use(
    ensureLocalLayout(
      fontData,
      font,
      text,
      width,
      fontSize,
      hyphenate,
      profile,
      signature,
    ),
  );

  useLayoutMeasurement(
    outputRef,
    width,
    layout.elapsedMs,
    signature,
    "local",
    dispatch,
  );

  if (layout.error) {
    return (
      <div className="output-error" role="status">
        {layout.error}
      </div>
    );
  }

  return (
    <div
      ref={outputRef}
      className="engine-output local-output"
      style={
        {
          "--measure": `${width}px`,
          width,
          fontFamily: `"${font.family}"`,
          fontSize,
          fontWeight: font.weight,
          lineHeight: `${lineHeight}px`,
        } as CSSProperties
      }
      aria-label={`knuth-plass-wrap output in ${font.label}`}
    >
      {keyedLines(layout.lines).map(({ line, key }) => {
        const hzLine = line as HzLine;
        const widthAdjusted = "wdth" in hzLine && Math.abs(hzLine.wdth - 100) > 0.01;
        return (
          <div
            className="kp-line"
            data-hyphenated={line.breakKind.endsWith("hyphen") ? "true" : undefined}
            data-microtype={widthAdjusted ? "true" : undefined}
            data-testid="local-line"
            key={key}
            style={{
              width,
              height: lineHeight,
              ...lineStyle(line, fontSize),
            }}
          >
            {line.text}
          </div>
        );
      })}
    </div>
  );
}

const inlineFonts = [{ family: "Lab DM Mono", source: "/fonts/DMMono-Regular.ttf" }];
const inlineContent = (
  <>
    A production article may combine <em>emphasis</em>,{" "}
    <a href={JUSTIF_REPO} target="_blank" rel="noreferrer">
      a link to the original source with a description long enough to cross several lines
    </a>, <strong>strong warnings</strong>, and an unbreakable <code>white-space token</code>{" "}
    inside one paragraph. Line breaking is only useful if those semantics, selection behavior,
    and accessible relationships survive the layout pass.
  </>
);

function RichOutput({
  font, width, fontSize, profile, signature, dispatch,
}: {
  font: ComparisonFont;
  width: number;
  fontSize: number;
  profile: Profile;
  signature: string;
  dispatch: Dispatch<MetricAction>;
}): ReactNode {
  const outputRef = useRef<HTMLDivElement>(null);
  useLayoutMeasurement(outputRef, width, null, signature, "local", dispatch);
  const typography = useMemo(() => ({
    fontFamily: `"${font.family}"`, fontSize, fontWeight: font.weight,
    lineHeight: `${Math.round(fontSize * 1.55)}px`,
  }), [font, fontSize]);
  return (
    <div ref={outputRef} style={{ width }}>
      <KnuthPlassParagraph
        style={typography}
        className="engine-output local-output rich-output"
        font={font.fileUrl}
        fonts={inlineFonts}
        similarityDemerits={profile === "product" ? 2000 : 0}
        lang="en"
        aria-label={`knuth-plass-wrap output in ${font.label}`}
      >
        {inlineContent}
      </KnuthPlassParagraph>
      <span className="engine-status rich-status" role="status">
        <span aria-hidden="true" />
        <span className="enhanced-label">enhanced</span>
        <span className="native-label">native fallback</span>
        <span className="loading-label">enhancing</span>
      </span>
    </div>
  );
}

function JustifOutput({
  font,
  html,
  width,
  fontSize,
  hyphenate,
  profile,
  signature,
  dispatch,
}: {
  font: ComparisonFont;
  html: string;
  width: number;
  fontSize: number;
  hyphenate: boolean;
  profile: Profile;
  signature: string;
  dispatch: Dispatch<MetricAction>;
}): ReactNode {
  use(ensureCssFont(font));
  const outputRef = useRef<HTMLParagraphElement>(null);
  const statusRef = useRef<HTMLSpanElement>(null);
  const lineHeight = Math.round(fontSize * 1.55);

  useJustifParagraph({
    elementRef: outputRef,
    statusRef,
    html,
    width,
    hyphenate,
    profile,
    signature,
    dispatch,
  });

  return (
    <>
      <p
        ref={outputRef}
        className="engine-output justif-output"
        data-testid="justif-output"
        style={
          {
            "--measure": `${width}px`,
            width,
            fontFamily: `"${font.family}"`,
            fontSize,
            fontWeight: font.weight,
            lineHeight: `${lineHeight}px`,
            textAlign: "justify",
            fontOpticalSizing: "auto",
          } as CSSProperties
        }
        lang="en"
        aria-label={`Justif output in ${font.label}`}
      />
      <span
        ref={statusRef}
        className="engine-status"
        data-state="busy"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <span aria-hidden="true" />
        <span data-status-label>enhancing</span>
      </span>
    </>
  );
}

function LoadingOutput({ width }: { width: number }): ReactNode {
  return (
    <div className="output-loading" style={{ width }} role="status">
      <span />
      Loading the real font and layout engine…
    </div>
  );
}

function MetricGrid({
  metrics,
  engine,
}: {
  metrics: LayoutMetrics;
  engine: EngineKey;
}): ReactNode {
  const cells = [
    ["Lines", metrics.lines > 0 ? String(metrics.lines) : "—"],
    ["Hyphen breaks", String(metrics.hyphens)],
    ["Space spread", formatPx(metrics.gapSpread)],
    ["Last-line fill", formatPercent(metrics.lastLineFill)],
    ["Glyph-fit lines", String(metrics.microLines)],
  ];

  return (
    <dl className="metric-grid" aria-label={`${engine} live measurements`}>
      {cells.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function EngineCard({
  engine,
  metrics,
  children,
  richCase,
  width,
}: {
  engine: EngineKey;
  metrics: LayoutMetrics;
  children: ReactNode;
  richCase: boolean;
  width: number;
}): ReactNode {
  const local = engine === "local";
  return (
    <article
      className={`engine-card engine-card-${engine}`}
      style={{ "--card-measure": `${width}px` } as CSSProperties}
    >
      <header className="engine-card-header">
        <div>
          <span className="engine-index">{local ? "A" : "B"}</span>
          <div>
            <p>{local && !richCase ? "font binary → line records" : "HTML → enhanced HTML"}</p>
            <h3>{local ? "knuth-plass-wrap" : "Justif"}</h3>
          </div>
        </div>
        <span className="version-chip">{local ? "local build" : `v${justifVersion}`}</span>
      </header>

      <div className="engine-feature-strip">
        {local ? (
          <>
            <span>Rust / WASM</span>
            <span>Harfrust shaping</span>
            <span>headless API</span>
          </>
        ) : (
          <>
            <span>TypeScript</span>
            <span>Canvas + DOM</span>
            <span>progressive</span>
          </>
        )}
      </div>

      <div className="output-frame">
        <div className="ruler ruler-left" aria-hidden="true" />
        <div className="ruler ruler-right" aria-hidden="true" />
        <div className="output-scroll">{children}</div>
      </div>

      <MetricGrid metrics={metrics} engine={engine} />

      {richCase && (
        <div className="semantic-result">
          <span>{metrics.semanticNodes}</span>
          {local
            ? " original inline elements remain in the paragraph."
            : " inline semantic elements remain in the enhanced paragraph."}
        </div>
      )}

      {metrics.overhang > 0.75 && (
        <p className="overhang-note">
          Edge paint reaches {metrics.overhang.toFixed(1)} px past the measure
          {local ? "." : " (often intentional punctuation protrusion)."}
        </p>
      )}
    </article>
  );
}

function ProfileSwitch({
  value,
  onChange,
}: {
  value: Profile;
  onChange: (profile: Profile) => void;
}): ReactNode {
  return (
    <fieldset className="profile-switch">
      <legend>Comparison profile</legend>
      <div>
        <button
          type="button"
          aria-pressed={value === "controlled"}
          onClick={() => onChange("controlled")}
        >
          <span>Matched flex</span>
          <small>non-shared microtype off</small>
        </button>
        <button
          type="button"
          aria-pressed={value === "product"}
          onClick={() => onChange("product")}
        >
          <span>Product features</span>
          <small>each project’s native strengths</small>
        </button>
      </div>
    </fieldset>
  );
}

interface MetricsState {
  signature: string;
  values: Record<EngineKey, LayoutMetrics>;
}

function metricsReducer(
  state: MetricsState,
  action: MetricAction,
): MetricsState {
  const currentValues =
    state.signature === action.signature
      ? state.values
      : { local: EMPTY_METRICS, justif: EMPTY_METRICS };
  if (metricEqual(currentValues[action.engine], action.metrics)) {
    return state.signature === action.signature
      ? state
      : { signature: action.signature, values: currentValues };
  }
  return {
    signature: action.signature,
    values: { ...currentValues, [action.engine]: action.metrics },
  };
}

function LiveLab(): ReactNode {
  const [caseId, setCaseId] = useState(() =>
    new URLSearchParams(location.search).get("case") === "inline" ? "inline" : "balanced",
  );
  const activeCase =
    COMPARISON_CASES.find((candidate) => candidate.id === caseId) ??
    COMPARISON_CASES[0];
  const [fontId, setFontId] = useState(activeCase.recommendedFont);
  const [width, setWidth] = useState(activeCase.recommendedWidth);
  const [fontSize, setFontSize] = useState(caseId === "inline" ? 17 : 18);
  const [hyphenate, setHyphenate] = useState(true);
  const [profile, setProfile] = useState<Profile>("controlled");
  const [customText, setCustomText] = useState("");

  const font =
    COMPARISON_FONTS.find((candidate) => candidate.id === fontId) ??
    COMPARISON_FONTS[0];
  const richCase = Boolean(activeCase.html) && !customText.trim();
  const text = customText.trim() || activeCase.text;
  const html =
    customText.trim().length > 0
      ? escapeHtml(customText)
      : (activeCase.html ?? escapeHtml(activeCase.text));
  const signature = `${caseId}-${fontId}-${width}-${fontSize}-${hyphenate}-${profile}-${text}`;
  const [metricsState, dispatch] = useReducer(metricsReducer, {
    signature,
    values: { local: EMPTY_METRICS, justif: EMPTY_METRICS },
  });
  const metrics =
    metricsState.signature === signature
      ? metricsState.values
      : { local: EMPTY_METRICS, justif: EMPTY_METRICS };

  const activateCase = (nextCase: ComparisonCase): void => {
    setCaseId(nextCase.id);
    setFontId(nextCase.recommendedFont);
    setWidth(nextCase.recommendedWidth);
    setFontSize(
      COMPARISON_FONTS.find((font) => font.id === nextCase.recommendedFont)
        ?.size ?? 18,
    );
    setCustomText("");
  };

  return (
    <section className="lab-section" id="live-lab" aria-labelledby="lab-title">
      <div className="section-heading lab-heading">
        <div>
          <span className="section-number">01 / Live evidence</span>
          <h2 id="lab-title">One input. Two engines.</h2>
        </div>
        <p>
          The panes use the same repository-bundled TTF, content-box width,
          and font size. Both panes use manual hyphenation for rich HTML.
          Measurements come from the painted text in this browser.
        </p>
      </div>

      <div
        className="case-picker"
        role="group"
        aria-label="Comparison tests"
      >
        {COMPARISON_CASES.map((testCase) => (
          <button
            key={testCase.id}
            type="button"
            aria-pressed={activeCase.id === testCase.id}
            onClick={() => activateCase(testCase)}
          >
            <span>{testCase.number}</span>
            <strong>{testCase.shortLabel}</strong>
          </button>
        ))}
      </div>

      <div className="test-brief">
        <div>
          <span>Current test</span>
          <h3>{activeCase.label}</h3>
          <p>{activeCase.description}</p>
        </div>
        <p className="test-signal">
          <span aria-hidden="true">↳</span>
          {activeCase.signal}
        </p>
      </div>

      <div className="lab-controls">
        <ProfileSwitch value={profile} onChange={setProfile} />

        <fieldset className="control-cluster">
          <legend>Shared input</legend>
          <label>
            <span>Real font file</span>
            <select
              value={fontId}
              onChange={(event) => {
                const next = COMPARISON_FONTS.find(
                  (candidate) => candidate.id === event.target.value,
                );
                setFontId(event.target.value);
                if (next) setFontSize(next.size);
              }}
            >
              {COMPARISON_FONTS.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.label}
                  {candidate.hasWidthAxis ? " · wdth" : ""}
                </option>
              ))}
            </select>
            <small>{font.fileLabel}</small>
          </label>

          <label className="range-control">
            <span>
              Measure <output>{width} px</output>
            </span>
            <input
              type="range"
              min="230"
              max="520"
              step="2"
              value={width}
              onChange={(event) => setWidth(Number(event.target.value))}
            />
          </label>

          <label className="range-control">
            <span>
              Type size <output>{fontSize} px</output>
            </span>
            <input
              type="range"
              min="14"
              max="24"
              step="1"
              value={fontSize}
              onChange={(event) => setFontSize(Number(event.target.value))}
            />
          </label>

          <label className="check-control">
            <input
              type="checkbox"
              checked={hyphenate && !richCase}
              disabled={richCase}
              onChange={(event) => setHyphenate(event.target.checked)}
            />
            <span>
              Hyphenation
              <small>{richCase ? "Manual breaks in rich HTML" : "English patterns in both engines"}</small>
            </span>
          </label>
        </fieldset>

        <details className="custom-text-control">
          <summary>Edit the paragraph</summary>
          <label>
            <span>Plain-text override</span>
            <textarea
              rows={4}
              value={customText}
              placeholder={activeCase.text}
              onChange={(event) => setCustomText(event.target.value)}
            />
          </label>
          {customText && (
            <button type="button" onClick={() => setCustomText("")}>
              Restore test copy
            </button>
          )}
        </details>
      </div>

      <div className="profile-disclosure" data-profile={profile}>
        <strong>
          {profile === "controlled"
            ? "Matched-flex profile"
            : "Product-features profile"}
        </strong>
        <span>
          {profile === "controlled"
            ? "Nominal word-space stretch/shrink is matched at +50%/−20%. Local Hz/similarity and Justif’s extra microtype are off; each engine still keeps its own passes, penalties, emergency behavior, and hyphenation implementation."
            : "knuth-plass-wrap enables similarity and ±2% wdth for plain text where the font supports it. Justif uses its defaults: wdth expansion, tracking, protrusion, hanging punctuation, and a one-third last-line target."}
        </span>
      </div>

      <div className="comparison-overflow">
        <div className="comparison-grid" key={richCase ? "rich" : signature}>
          <EngineCard
            engine="local"
            metrics={metrics.local}
            richCase={richCase}
            width={width}
          >
            <Suspense fallback={<LoadingOutput width={width} />}>
              {richCase ? (
                <RichOutput
                  font={font}
                  width={width}
                  fontSize={fontSize}
                  profile={profile}
                  signature={signature}
                  dispatch={dispatch}
                />
              ) : (
                <LocalOutput
                  font={font}
                  text={text}
                  width={width}
                  fontSize={fontSize}
                  hyphenate={hyphenate}
                  profile={profile}
                  signature={signature}
                  dispatch={dispatch}
                />
              )}
            </Suspense>
          </EngineCard>

          <EngineCard
            engine="justif"
            metrics={metrics.justif}
            richCase={richCase}
            width={width}
          >
            <Suspense fallback={<LoadingOutput width={width} />}>
              <JustifOutput
                font={font}
                html={html}
                width={width}
                fontSize={fontSize}
                hyphenate={hyphenate && !richCase}
                profile={profile}
                signature={signature}
                dispatch={dispatch}
              />
            </Suspense>
          </EngineCard>
        </div>
      </div>

      <div className="measurement-key" role="note">
        <strong>How to read the live numbers</strong>
        <p>
          “Space spread” is the widest minus narrowest painted inter-word gap
          across non-final lines; lower can indicate a more even page color,
          but it is not a universal quality score. “Glyph-fit lines” counts
          lines with measurable wdth or tracking changes beyond ordinary
          word-space justification.
        </p>
      </div>
    </section>
  );
}

function ArchitectureSection(): ReactNode {
  return (
    <section className="architecture-section" id="architecture" aria-labelledby="architecture-title">
      <div className="section-heading">
        <div>
          <span className="section-number">02 / Under the hood</span>
          <h2 id="architecture-title">Same algorithmic family. Different boundary.</h2>
        </div>
        <p>
          “Both use Knuth–Plass” is true and still incomplete. Their most
          consequential decision is where font truth comes from and what shape
          the result must keep.
        </p>
      </div>

      <div className="pipeline-grid">
        <article className="pipeline-card pipeline-local">
          <header>
            <span>A</span>
            <div>
              <p>knuth-plass-wrap</p>
              <h3>Own the measurement model</h3>
            </div>
          </header>
          <ol>
            <li>
              <span>01</span>
              <div>
                <strong>Read exact font bytes</strong>
                <p>TTF/OTF input is parsed and shaped inside WASM.</p>
              </div>
            </li>
            <li>
              <span>02</span>
              <div>
                <strong>Shape with Harfrust</strong>
                <p>Glyph advances feed UAX #14 boxes, glue, and penalties.</p>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <strong>Choose global breaks</strong>
                <p>Active nodes accumulate cubic badness and demerits.</p>
              </div>
            </li>
            <li>
              <span>04</span>
              <div>
                <strong>Return line records</strong>
                <p>Render directly in HTML or React, or use the line data in Canvas, SVG and Node.</p>
              </div>
            </li>
          </ol>
        </article>

        <article className="pipeline-card pipeline-justif">
          <header>
            <span>B</span>
            <div>
              <p>Justif</p>
              <h3>Meet the browser where it is</h3>
            </div>
          </header>
          <ol>
            <li>
              <span>01</span>
              <div>
                <strong>Scan styled inline DOM</strong>
                <p>Text runs retain computed fonts, links, emphasis, and code.</p>
              </div>
            </li>
            <li>
              <span>02</span>
              <div>
                <strong>Measure through the browser</strong>
                <p>Canvas handles ordinary runs; DOM probes cover harder CSS.</p>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <strong>Break and allocate microtype</strong>
                <p>Spacing, wdth, tracking, protrusion, and endings share the work.</p>
              </div>
            </li>
            <li>
              <span>04</span>
              <div>
                <strong>Rewrite, verify, correct</strong>
                <p>Inline spans and real break joints are checked against DOM geometry.</p>
              </div>
            </li>
          </ol>
        </article>
      </div>

      <div className="architecture-verdict">
        <p>the actual fork in the road</p>
        <div>
          <strong>Deterministic, explicit font input</strong>
          <span aria-hidden="true">↔</span>
          <strong>Faithful, progressive HTML integration</strong>
        </div>
      </div>
    </section>
  );
}

function ComparisonMatrix(): ReactNode {
  return (
    <section className="matrix-section" id="matrix" aria-labelledby="matrix-title">
      <div className="section-heading">
        <div>
          <span className="section-number">03 / Side-by-side</span>
          <h2 id="matrix-title">The implementation ledger</h2>
        </div>
        <p>
          This comparison covers the code in this repo at v2.0.0 and
          Justif v{justifVersion}.
        </p>
      </div>

      <div className="matrix-scroll">
        <table className="comparison-table">
          <thead>
            <tr>
              <th scope="col">Question</th>
              <th scope="col">
                <span>A</span>
                knuth-plass-wrap
              </th>
              <th scope="col">
                <span>B</span>
                Justif
              </th>
            </tr>
          </thead>
          <tbody>
            {COMPARISON_ROWS.map((row) => (
              <tr key={row.criterion}>
                <th scope="row">{row.criterion}</th>
                <td>{row.local}</td>
                <td>{row.justif}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function TradeoffsSection(): ReactNode {
  return (
    <section className="tradeoffs-section" id="tradeoffs" aria-labelledby="tradeoffs-title">
      <div className="section-heading">
        <div>
          <span className="section-number">04 / Pros & cons</span>
          <h2 id="tradeoffs-title">Choose the failure mode you can own.</h2>
        </div>
        <p>
          Neither project dominates every axis. The right choice follows your
          rendering boundary, font access, semantic requirements, and tolerance
          for browser-specific measurement work.
        </p>
      </div>

      <div className="tradeoff-grid">
        <article className="tradeoff-card tradeoff-local">
          <div className="tradeoff-title">
            <span>A</span>
            <div>
              <p>knuth-plass-wrap</p>
              <h3>Best when lines are your data</h3>
            </div>
          </div>
          <div className="tradeoff-columns">
            <div>
              <h4>Advantages</h4>
              <ul>
                <li>Shapes the supplied font and verifies each line at its final axis settings.</li>
                <li>Headless line data works beyond ordinary article DOM.</li>
                <li>Rust/WASM engine and reusable font handles isolate the core.</li>
                <li>UAX #14 opportunities and 17 on-demand hyphenation tries.</li>
                <li>Optional wdth-axis Hz adjustment measures the actual line text.</li>
              </ul>
            </div>
            <div>
              <h4>Costs & limits</h4>
              <ul>
                <li>Every typeface used in a rich paragraph needs a matching font file.</li>
                <li>Unsupported inline styles, missing glyphs and mixed directions use native wrapping.</li>
                <li>Automatic hyphenation and per-line width adjustment apply to plain text.</li>
                <li>writingMode is accepted but horizontal width is still the optimization axis.</li>
                <li>The legacy KPHarfrustCard demo subtracts a 10 px safety allowance for measurement/render drift; this lab deliberately does not.</li>
              </ul>
            </div>
          </div>
        </article>

        <article className="tradeoff-card tradeoff-justif">
          <div className="tradeoff-title">
            <span>B</span>
            <div>
              <p>Justif</p>
              <h3>Best when the paragraph must stay HTML</h3>
            </div>
          </div>
          <div className="tradeoff-columns">
            <div>
              <h4>Advantages</h4>
              <ul>
                <li>Progressively enhances existing markup and keeps native fallback.</li>
                <li>Preserves wrapping links, emphasis, code, selection, search, and assistive semantics.</li>
                <li>Supports richer microtype: protrusion, tracking, wdth, hanging punctuation, endings.</li>
                <li>Tracks width changes and font loading; includes CJK kinsoku and pure RTL handling.</li>
                <li>No font-byte access or WASM bootstrap is required for the DOM API.</li>
              </ul>
            </div>
            <div>
              <h4>Costs & limits</h4>
              <ul>
                <li>Canvas/DOM calibration and correction make the implementation browser-sensitive.</li>
                <li>Mixed bidi, vertical text, Thai, Lao, Khmer, images, and forms fall back to browser layout.</li>
                <li>Managed inline elements are clones; direct event listeners and old node references do not follow.</li>
                <li>Style changes require a rescan. Content changes require a new controller.</li>
                <li>Avoiding a first-paint reflow can mean render-blocking the enhancer.</li>
              </ul>
            </div>
          </div>
        </article>
      </div>

      <div className="decision-grid">
        <article>
          <span>Use A</span>
          <h3>Custom renderer or controlled font pipeline</h3>
          <p>
            Canvas, SVG, server output, export tools, or any system where line
            records are more valuable than preserving arbitrary browser markup.
          </p>
        </article>
        <article>
          <span>Use B</span>
          <h3>Long-form editorial HTML</h3>
          <p>
            Articles, essays, and documentation where links, emphasis, code,
            accessibility, and graceful no-JS fallback are non-negotiable.
          </p>
        </article>
        <article>
          <span>Prototype first</span>
          <h3>Mixed scripts or complex layout</h3>
          <p>
            Both have explicit boundaries. Test your exact fonts, scripts,
            markup, resize behavior, copy behavior, and fallback path before
            committing.
          </p>
        </article>
      </div>
    </section>
  );
}

function MethodSection(): ReactNode {
  return (
    <section className="method-section" id="method" aria-labelledby="method-title">
      <div className="section-heading">
        <div>
          <span className="section-number">05 / Method & sources</span>
          <h2 id="method-title">What this comparison does—and does not—prove.</h2>
        </div>
        <p>
          The live examples are reproducible product behavior, not a universal
          ranking. A single paragraph and width can favor one breakpoint path;
          production evaluation should sweep widths, fonts, scripts, and real
          document structures.
        </p>
      </div>

      <div className="method-grid">
        <article>
          <span>Controlled here</span>
          <ul>
            <li>Exact same self-hosted font URL and bytes</li>
            <li>Same text, width, size, weight, line height, and language</li>
            <li>Font loading completes before either engine runs</li>
            <li>Matched-flex mode disables non-shared microtype</li>
            <li>Visible metrics come from a common Range-based DOM reader</li>
          </ul>
        </article>
        <article>
          <span>Not a benchmark</span>
          <ul>
            <li>No performance ranking or end-to-end benchmark</li>
            <li>Engine work and DOM enhancement cover different scopes</li>
            <li>No warmup distribution or randomized engine order</li>
            <li>No claim that lower space spread always means better type</li>
            <li>Intentional protrusion is reported, not scored as failure</li>
          </ul>
        </article>
        <article>
          <span>Current environment</span>
          <dl>
            <div>
              <dt>Browser</dt>
              <dd>{typeof navigator === "undefined" ? "browser runtime" : navigator.userAgent}</dd>
            </div>
            <div>
              <dt>Device pixel ratio</dt>
              <dd>{typeof window === "undefined" ? "—" : window.devicePixelRatio}</dd>
            </div>
            <div>
              <dt>Font source</dt>
              <dd>Repository-bundled Google Fonts TTFs</dd>
            </div>
          </dl>
        </article>
      </div>

      <div className="source-list">
        <a href={LOCAL_REPO} target="_blank" rel="noreferrer">
          <span>Source 01</span>
          <strong>knuth-plass-wrap repository</strong>
          <small>Rust/WASM engine, React renderer, tests, real fonts ↗</small>
        </a>
        <a href={JUSTIF_RELEASE} target="_blank" rel="noreferrer">
          <span>Source 02</span>
          <strong>Justif release</strong>
          <small>Published package v{justifVersion} ↗</small>
        </a>
        <a href={HN_THREAD} target="_blank" rel="noreferrer">
          <span>Source 03</span>
          <strong>Show HN discussion</strong>
          <small>Launch context, author clarifications, user reports ↗</small>
        </a>
        <a href="https://justif.lyall.co/" target="_blank" rel="noreferrer">
          <span>Source 04</span>
          <strong>Justif’s own demo</strong>
          <small>Browser comparison and full option surface ↗</small>
        </a>
      </div>

      <p className="font-note">
        Font binaries used here come from this repository’s Google Fonts
        download set. See <a href="/fonts/OFL.txt">font licensing</a>{" "}
        and the individual upstream family directories for copyright notices.
      </p>
    </section>
  );
}

export default function App(): ReactNode {
  return (
    <div className="site-shell">
      <header className="site-header">
        <a className="wordmark" href="#top" aria-label="Type systems comparison home">
          <span>KP</span>
          <strong>Type systems / field report 01</strong>
        </a>
        <nav aria-label="Page sections">
          <a href="#live-lab">Live lab</a>
          <a href="#architecture">Architecture</a>
          <a href="#tradeoffs">Pros & cons</a>
          <a href="#method">Method</a>
        </nav>
        <a className="source-button" href={LOCAL_REPO} target="_blank" rel="noreferrer">
          View source <span aria-hidden="true">↗</span>
        </a>
      </header>

      <main id="top">
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <p className="eyebrow">
              <span>Implementation comparison</span>
              <span>29 December 2026</span>
            </p>
            <h1 id="hero-title">
              Same paragraph.{" "}
              <br />
              <em>Two philosophies.</em>
            </h1>
            <p className="hero-deck">
              A code-grounded comparison of <strong>knuth-plass-wrap</strong>{" "}
              and <strong>Justif</strong>, running side by side with the same font files.
            </p>
            <div className="hero-actions">
              <a href="#live-lab">
                Run the comparison <span aria-hidden="true">↓</span>
              </a>
              <a href={HN_THREAD} target="_blank" rel="noreferrer">
                Read the HN launch <span aria-hidden="true">↗</span>
              </a>
            </div>
          </div>

          <div className="hero-thesis">
            <span className="hero-thesis-label">The short version</span>
            <p>
              Both optimize paragraph-wide line breaks. The local repo wants to
              <strong> own font shaping and return lines</strong>. Justif wants
              to <strong> preserve the browser paragraph and enhance it</strong>.
            </p>
            <div className="thesis-axis" aria-label="Architectural spectrum">
              <div>
                <span>A</span>
                <strong>renderer</strong>
                <small>font bytes in</small>
              </div>
              <i aria-hidden="true" />
              <div>
                <span>B</span>
                <strong>enhancer</strong>
                <small>styled DOM in</small>
              </div>
            </div>
            <p className="hero-thesis-note">
              The better choice is determined less by Knuth–Plass itself than
              by which boundary your product must preserve.
            </p>
          </div>
        </section>

        <div className="release-strip" aria-label="Compared releases">
          <div>
            <span>A</span>
            <strong>knuth-plass-wrap 2.0.0</strong>
            <small>this working tree</small>
          </div>
          <div>
            <span>B</span>
            <strong>Justif {justifVersion}</strong>
            <small>pinned npm release</small>
          </div>
          <a href={JUSTIF_REPO} target="_blank" rel="noreferrer">
            Both MIT licensed <span aria-hidden="true">↗</span>
          </a>
        </div>

        <LiveLab />
        <ArchitectureSection />
        <ComparisonMatrix />
        <TradeoffsSection />
        <MethodSection />
      </main>

      <footer className="site-footer">
        <div>
          <span>KP</span>
          <p>
            Built from live source inspection and real browser output.
            <br />
            No screenshot stand-ins; no generic-font approximation.
          </p>
        </div>
        <div>
          <a href={LOCAL_REPO} target="_blank" rel="noreferrer">
            Local source ↗
          </a>
          <a href={JUSTIF_REPO} target="_blank" rel="noreferrer">
            Justif source ↗
          </a>
          <a href="#top">Back to top ↑</a>
        </div>
      </footer>
    </div>
  );
}
