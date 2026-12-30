import { TypographyLab } from "./TypographyLab";
import { TeXReference } from "./TeXReference";
import { BreakMap } from "./BreakMap";
import { KnuthPlassParagraph } from "../react/KnuthPlassParagraph";
import { keyedLines } from "../lib/keyed-lines";
import { version as packageVersion } from "../../package.json";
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
const JUSTIF_DOCS = JUSTIF_REPO + "#interactive-inline-content";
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

const productSpacing = { pull: 0.7, shrink: 1 / 3 };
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
  font, width, fontSize, profile, signature, dispatch, insets, hyphenate, content,
}: {
  content: ReactNode;
  insets: boolean;
  hyphenate: boolean;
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
        className={insets ? "engine-output local-output rich-output padded" : "engine-output local-output rich-output"}
        font={font.fileUrl}
        fonts={inlineFonts}
        opticalMargin={profile === "product"}
        hz={profile === "product" ? font.hzRange : undefined}
        similarityDemerits={profile === "product" ? 2000 : 0}
        hyphenate={hyphenate}
        spacing={profile === "product" ? productSpacing : undefined}
        tracking={profile === "product" ? 0.03 : 0}
        lastLineMinWidth={profile === "product" ? 0.33 : 0}
        lang="en"
        aria-label={`knuth-plass-wrap output in ${font.label}`}
      >
        {content}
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
    ["Widest gap", formatPx(metrics.widestGap)],
    ["Last-line fill", formatPercent(metrics.lastLineFill)],
    ["Glyph-fit lines", String(metrics.microLines)],
  ];

  return (
    <dl className="metric-grid" aria-label={`${engine} live measurements`}
      data-gap={metrics.widestGap} data-fill={metrics.lastLineFill} data-hyphens={metrics.hyphens}>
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
        <span className="version-chip">v{local ? packageVersion : justifVersion}</span>
      </header>

      <div className="engine-feature-strip">
        {local ? (
          <>
            <span>Rust / WASM</span>
            <span>Harfrust shaping</span>
            <span>{richCase ? "React hydration" : "line records"}</span>
          </>
        ) : (
          <>
            <span>TypeScript</span>
            <span>Canvas + DOM</span>
            <span>{richCase ? "inline clones" : "HTML enhancement"}</span>
          </>
        )}
      </div>

      <div className="output-frame">
        <div className="ruler ruler-left" aria-hidden="true" />
        <div className="ruler ruler-right" aria-hidden="true" />
        <div className="output-scroll">{children}</div>
      </div>

      <MetricGrid metrics={metrics} engine={engine} />

      {richCase && metrics.originalLink !== null && (
        <div className="semantic-result" data-original-link={metrics.originalLink}>
          <strong>{metrics.originalLink ? "Original link" : "Cloned link"}</strong>
          {" · "}{metrics.linkLines} {metrics.linkLines === 1 ? "line" : "lines"}.{" "}
          {metrics.originalLink
            ? "A listener attached directly to this link stays with it."
            : "Use a listener on the paragraph to handle clicks on the clone."}
        </div>
      )}

      {metrics.overhang > 0.75 && (
        <p className="overhang-note">
          Edge paint reaches {metrics.overhang.toFixed(1)} px past the measure
          {" (includes hanging punctuation)."}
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
  const [padCode, setPadCode] = useState(false);
  const [customText, setCustomText] = useState("");

  const font =
    COMPARISON_FONTS.find((candidate) => candidate.id === fontId) ??
    COMPARISON_FONTS[0];
  const richCase = Boolean(activeCase.html) && !customText.trim();
  const richRender = richCase || (caseId === "punctuation" && profile === "product");
  const insets = richCase && padCode;
  const manualOnly = richCase && profile === "controlled";
  const text = customText.trim() || activeCase.text;
  const html =
    customText.trim().length > 0
      ? escapeHtml(customText)
      : (activeCase.html ?? escapeHtml(activeCase.text));
  const signature = `${caseId}-${fontId}-${width}-${fontSize}-${hyphenate}-${profile}-${insets}-${text}`;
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
    setPadCode(false);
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
          <span className="section-number">01 / Browser comparison</span>
          <h2 id="lab-title">One input. Two engines.</h2>
        </div>
        <p>
          The panes use the same repository-bundled TTF, content-box width,
          and font size. The numbers below each pane come from the text
          rendered in this browser.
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

      {richCase && (
        <div className="inline-controls">
          <label>
            <input type="checkbox" checked={padCode} onChange={(event) => setPadCode(event.target.checked)} />
            Add padding and a border to code
          </label>
          <span>{insets
            ? "Both engines now measure the inline box. Try a narrower column."
            : "Check whether each rendered link is the same DOM node as the original."}</span>
        </div>
      )}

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
              checked={hyphenate && !manualOnly}
              disabled={manualOnly}
              onChange={(event) => setHyphenate(event.target.checked)}
            />
            <span>
              Hyphenation
              <small>{manualOnly ? "Manual breaks in both panes" : "English patterns in both engines"}</small>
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
            ? "Both engines start with +50% stretch and −20% shrink for spaces. Extra microtype is off. Penalties and emergency breaks still differ. Rich HTML uses manual hyphenation in both panes."
            : "Both rich renderers hang punctuation and target a 33% final line. Local tracking is capped at ±0.03 em. Roboto Flex also allows width adjustment."}
        </span>
      </div>

      <div className="comparison-overflow">
        <div className={insets ? "comparison-grid with-insets" : "comparison-grid"} key={richCase ? "rich" : signature}>
          <EngineCard
            engine="local"
            metrics={metrics.local}
            richCase={richRender}
            width={width}
          >
            <Suspense fallback={<LoadingOutput width={width} />}>
              {richRender ? (
                <RichOutput
                  content={richCase ? inlineContent : text}
                  insets={insets}
                  hyphenate={hyphenate && !manualOnly}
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
            richCase={richRender}
            width={width}
          >
            <Suspense fallback={<LoadingOutput width={width} />}>
              <JustifOutput
                font={font}
                html={html}
                width={width}
                fontSize={fontSize}
                hyphenate={hyphenate && !manualOnly}
                profile={profile}
                signature={signature}
                dispatch={dispatch}
              />
            </Suspense>
          </EngineCard>
        </div>
      </div>

      <BreakMap text={text} local={metrics.local.lineText} justif={metrics.justif.lineText} />

      <div className="measurement-key" role="note">
        <strong>How to read the live numbers</strong>
        <p>
          “Widest gap” measures the largest space between words before the
          final line. “Space spread” subtracts the smallest such space from
          the largest. “Glyph-fit lines” counts lines with a width-axis or
          tracking adjustment. Run <code>pnpm compare:justif</code> after building
          the demo for a 15-width test of the Rich HTML sample in three browsers.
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
          <h2 id="architecture-title">How each engine measures text</h2>
        </div>
        <p>
          Both engines choose line breaks across a paragraph and can render
          rich HTML. Their measurements come from different places, and they
          handle browser differences in different ways.
        </p>
      </div>

      <div className="pipeline-grid">
        <article className="pipeline-card pipeline-local">
          <header>
            <span>A</span>
            <div>
              <p>knuth-plass-wrap</p>
              <h3>Measure a file or a CSS stack</h3>
            </div>
          </header>
          <ol>
            <li>
              <span>01</span>
              <div>
                <strong>Resolve each style</strong>
                <p>Use the browser’s font stack or supply font files. Only matching registered faces load.</p>
              </div>
            </li>
            <li>
              <span>02</span>
              <div>
                <strong>Measure styled text</strong>
                <p>Harfrust shapes registered files. For CSS stacks, hidden spans measure advances in the browser.</p>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <strong>Choose global breaks</strong>
                <p>The solver weighs spacing and break penalties for the whole paragraph.</p>
              </div>
            </li>
            <li>
              <span>04</span>
              <div>
                <strong>Apply or export the lines</strong>
                <p>The rich adapter styles the original tree and checks the result. The core also returns line records.</p>
              </div>
            </li>
          </ol>
        </article>

        <article className="pipeline-card pipeline-justif">
          <header>
            <span>B</span>
            <div>
              <p>Justif</p>
              <h3>Measure the styled paragraph</h3>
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
                <p>Canvas measures ordinary runs. DOM probes handle more complex styles.</p>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <strong>Choose breaks and fit the lines</strong>
                <p>The engine balances word spacing, glyph width, tracking, optical margins and the final line.</p>
              </div>
            </li>
            <li>
              <span>04</span>
              <div>
                <strong>Render and check the new tree</strong>
                <p>The writer lays out cloned inline elements, checks the result and can adjust spacing.</p>
              </div>
            </li>
          </ol>
        </article>
      </div>

      <div className="architecture-verdict">
        <p>How each engine delivers rich text</p>
        <div>
          <strong>Keep the original elements</strong>
          <span aria-hidden="true">↔</span>
          <strong>Measure and fit a cloned tree</strong>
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
          <h2 id="matrix-title">What each engine supports</h2>
        </div>
        <p>
          Compare knuth-plass-wrap v{packageVersion} with Justif v{justifVersion}
          for rich HTML, React integration and browser typography.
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
          <h2 id="tradeoffs-title">Which fits your website?</h2>
        </div>
        <p>
          Start with the fonts and the markup your site already uses.
          Check direct event handlers, the scripts you publish in, and how
          often a reader sees a very short last line or an unusually wide space.
        </p>
      </div>

      <div className="tradeoff-grid">
        <article className="tradeoff-card tradeoff-local">
          <div className="tradeoff-title">
            <span>A</span>
            <div>
              <p>knuth-plass-wrap</p>
              <h3>Keep control of the original HTML</h3>
            </div>
          </div>
          <div className="tradeoff-columns">
            <div>
              <h4>Advantages</h4>
              <ul>
                <li>Keeps original links, refs and direct event listeners during rich reflow.</li>
                <li>Hydrates a server-rendered React paragraph without replacing its inline elements.</li>
                <li>Returns source offsets and reusable layout data for other renderers.</li>
                <li>Offers 17 hyphenation dictionaries for plain and rich text.</li>
                <li>Hangs punctuation and remeasures variable fonts at each fitted width.</li>
              </ul>
            </div>
            <div>
              <h4>Costs & limits</h4>
              <ul>
                <li>Browser font measurements can differ across devices.</li>
                <li>Unsupported inline styles, missing glyphs and mixed directions use native wrapping.</li>
                <li>Width-axis adjustment needs registered files with a wdth axis.</li>
                <li>WASM and font loading add work before the first optimized layout.</li>
                <li>Arabic and Hebrew require browser measurement and a single direction.</li>
              </ul>
            </div>
          </div>
        </article>

        <article className="tradeoff-card tradeoff-justif">
          <div className="tradeoff-title">
            <span>B</span>
            <div>
              <p>Justif</p>
              <h3>Fit existing editorial CSS</h3>
            </div>
          </div>
          <div className="tradeoff-columns">
            <div>
              <h4>Advantages</h4>
              <ul>
                <li>Progressively enhances existing markup and keeps native fallback.</li>
                <li>Measures decorated inline code and applies language patterns inside rich text.</li>
                <li>Can adjust tracking, hang punctuation and target a minimum last-line width.</li>
                <li>Covers Japanese break restrictions and single-direction Arabic or Hebrew.</li>
                <li>No font-byte access or WASM bootstrap is required for the DOM API.</li>
              </ul>
            </div>
            <div>
              <h4>Costs & limits</h4>
              <ul>
                <li>Font choice and measured spacing depend on the browser and installed fonts.</li>
                <li>Mixed directions, vertical text, images and form controls can require native layout.</li>
                <li>Cloned links need delegated handlers. An existing ref still points to the original link.</li>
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
          <h3>Interactive React articles</h3>
          <p>
            Choose the local adapter when a link already has a ref, a direct
            listener or focus that needs to survive reflow. Use the CSS fonts or register files for width adjustment.
          </p>
        </article>
        <article>
          <span>Use B</span>
          <h3>Existing publication templates</h3>
          <p>
            Choose Justif for custom hyphenation patterns or its automatic script. Delegate
            events to the surrounding paragraph.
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
          <h2 id="method-title">How to read the results</h2>
        </div>
        <p>
          These examples measure line placement and spacing in your browser.
          A small gap can come at the cost of more hyphens or a shorter final
          line. Check the actual paragraph alongside the numbers.
        </p>
      </div>

      <div className="method-grid">
        <article>
          <span>Controlled here</span>
          <ul>
            <li>Exact same self-hosted font URL and bytes</li>
            <li>Same text, width, size, weight, line height, and language</li>
            <li>Rich HTML uses Source Sans 3 by default and DM Mono for code</li>
            <li>Matched-flex mode disables non-shared microtype</li>
            <li>The same DOM Range reader measures both panes</li>
          </ul>
        </article>
        <article>
          <span>Limits of the comparison</span>
          <ul>
            <li>Timing is omitted because shaping and DOM enhancement involve different work</li>
            <li>Link identity compares object references before and after enhancement</li>
            <li>The local rich adapter may use native layout when a style is unsupported</li>
            <li>The gap metrics exclude the last line</li>
            <li>Edge measurements include intentional protrusion</li>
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
        <a href={JUSTIF_DOCS} target="_blank" rel="noreferrer">
          <span>Source 03</span>
          <strong>Justif integration guide</strong>
          <small>Cloned elements, delegated handlers and browser support ↗</small>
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
          <a href="#tex">TeX reference</a>
          <a href="#live-lab">Web lab</a>
          <a href="#typography">Typography</a>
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
              Knuth–Plass{" "}
              <br />
              <em>in the browser.</em>
            </h1>
            <p className="hero-deck">
              Check <strong>knuth-plass-wrap</strong> against LuaLaTeX for line breaking
              and against Justif for rich HTML in your browser.
            </p>
            <div className="hero-actions">
              <a href="#tex">
                Check TeX accuracy <span aria-hidden="true">↓</span>
              </a>
              <a href="?case=inline#live-lab">
                Compare rich HTML <span aria-hidden="true">↓</span>
              </a>
            </div>
          </div>

          <div className="hero-thesis">
            <span className="hero-thesis-label">The short version</span>
            <p>
              A <strong>TeX profile</strong> lets you check each break against
              a recorded LuaLaTeX run. The <strong>web profile</strong> keeps
              your links, event handlers and React refs intact as the text reflows.
            </p>
            <div className="thesis-axis" aria-label="Comparison methods">
              <div>
                <span>A</span>
                <strong>LuaLaTeX</strong>
                <small>layout accuracy</small>
              </div>
              <i aria-hidden="true" />
              <div>
                <span>B</span>
                <strong>Justif</strong>
                <small>HTML features</small>
              </div>
            </div>
            <p className="hero-thesis-note">
              Try the rich HTML example. Change the width and watch where
              the two engines choose different line endings.
            </p>
          </div>
        </section>

        <div className="release-strip" aria-label="Compared builds">
          <div>
            <span>A</span>
            <strong>knuth-plass-wrap</strong>
            <small>v{packageVersion}</small>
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

        <TeXReference load={ensureEngineFont} />
        <LiveLab />
        <TypographyLab />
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
            The TeX reference uses recorded line boxes. The web comparison runs in your browser.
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
