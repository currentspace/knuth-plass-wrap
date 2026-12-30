import { Suspense, use, useMemo, useState, type ReactNode } from "react";
import { KnuthPlassParagraph } from "../react/KnuthPlassParagraph";
import { layoutRuns } from "../core/runs";
import { retainFont, retainedHandle } from "../core/font-pool";
import { loadHyphenationLangs } from "../core/hyphenation";
import { COMPARISON_FONTS, type ComparisonFont } from "./comparison-data";
import { compareLines, sampleLines, sampleRuns, type Sample } from "./tex-sample";
import reference from "./tex-reference.json";

type Loader = (font: ComparisonFont) => Promise<ArrayBuffer>;
const results = new Map<Sample, Promise<number[][][]>>();
const mono: ComparisonFont = {
  id: "dm-mono", family: "Lab DM Mono", label: "DM Mono",
  fileLabel: "DMMono-Regular.ttf", fileUrl: "/fonts/DMMono-Regular.ttf",
  weight: 400, size: 13, hasWidthAxis: false,
};

function compose(sample: Sample, font: ComparisonFont, load: Loader) {
  let result = results.get(sample);
  if (!result) {
    const faces = sample.spans.some((span) => span.file) ? [font, mono] : [font];
    result = Promise.all(faces.map(load)).then(async (assets) => {
      if (sample.auto) await loadHyphenationLangs(["en"]);
      const releases: (() => void)[] = [];
      const handles = new Map<string, number>();
      try {
        for (const [i, asset] of assets.entries()) {
          releases.push(retainFont(asset));
          handles.set(faces[i].fileLabel, retainedHandle(asset));
        }
        const runs = sampleRuns(sample, handles);
        return sample.columns.map(({ width }) => sampleLines(layoutRuns(runs, {
          profile: "tex", lineWidth: width, hyphenate: sample.auto,
        })));
      } finally {
        for (const release of releases) release();
      }
    });
    results.set(sample, result);
  }
  return result;
}

function lineText(sample: Sample, lines: number[][], i: number) {
  if (!lines[i]) return "—";
  const end = lines[i][0];
  const mark = end < sample.source.length && sample.source[end - 1] !== " " ? "-" : "";
  return sample.source.slice(lines[i - 1]?.[0] ?? 0, end).trimEnd().replace(/\u00ad/gu, "") + mark;
}

const extraFonts = [{ family: mono.family, source: mono.fileUrl }];

function BrowserSample({ sample, font, width }: { sample: Sample; font: ComparisonFont; width: number }) {
  const typography = useMemo(() => ({
    fontFamily: font.family, fontSize: sample.size, lineHeight: 1.55, margin: "0 auto",
  }), [font, sample]);
  const content = useMemo(() => {
    if (!sample.spans.length) return sample.source;
    const children: ReactNode[] = [];
    let offset = 0;
    for (const span of sample.spans) {
      children.push(sample.source.slice(offset, span.start));
      children.push(
        <span key={span.start} style={{
          fontWeight: span.weight, fontFamily: span.file ? mono.family : undefined, fontSize: span.size,
        }}>{sample.source.slice(span.start, span.end)}</span>,
      );
      offset = span.end;
    }
    children.push(sample.source.slice(offset));
    return children;
  }, [sample]);
  return (
    <div className="tex-browser">
      <div className="tex-preview">
        <KnuthPlassParagraph profile="tex" lineWidth={width} lang="en" style={typography}
          fonts={extraFonts} font={font.fileUrl} hyphenate={sample.auto}>
          {content}
        </KnuthPlassParagraph>
      </div>
      <div>
        <h3>In this browser</h3>
        <p role="status">
          <span className="tex-enhanced">Verified line geometry</span>
          <span className="tex-native">Native wrapping</span>
          <span className="tex-loading">Checking layout…</span>
        </p>
        <p>
          This paragraph uses the React renderer at {width} px. It checks line
          positions and widths after layout. If that check fails, your browser
          wraps the original text. The table always shows the solver’s output.
        </p>
      </div>
    </div>
  );
}

function Measurements({ sample, load }: { sample: Sample; load: Loader }) {
  const [index, setIndex] = useState(() => {
    const target = typeof window === "undefined" ? 400 : Math.min(400, window.innerWidth - 80);
    return sample.columns.reduce((best, column, i) => column.width <= target ? i : best, 0);
  });
  const font = COMPARISON_FONTS.find((f) => f.id === sample.id);
  if (!font) throw new Error("Unknown reference font");
  const layouts = use(compose(sample, font, load));
  const scores = layouts.map((lines, i) => compareLines(lines, sample.columns[i].lines));
  const { width, lines } = sample.columns[index];
  const local = layouts[index];
  const errors = scores.flatMap((score) => score.errors);
  const exact = scores.filter((score) => score.exact).length;
  return (
    <>
      <div className="tex-stats" data-exact={exact}>
        <div><strong>{exact} / {layouts.length}</strong> widths with identical breaks</div>
        <div><strong>{errors.length}</strong> lines with matching source ranges</div>
        <div><strong>{errors.length ? Math.max(...errors).toFixed(4) + " px" : "—"}</strong> max advance difference</div>
      </div>
      <div className="tex-widths" role="group" aria-label="TeX column width">
        {sample.columns.map((column, i) => (
          <button type="button" key={column.width} onClick={() => setIndex(i)}
            aria-pressed={index === i} data-match={scores[i].exact}>
            {column.width}
          </button>
        ))}
      </div>
      <BrowserSample sample={sample} font={font} width={width} />
      <div className="tex-lines">
        <table>
          <caption>{font.label} · {sample.size} px{sample.spans.length > 0 && " with bold and 13 px DM Mono"} · {width} px column · {sample.auto ? "automatic English hyphenation" : "automatic hyphenation off"}</caption>
          <thead>
            <tr><th>Line</th><th>Text at the chosen break</th><th>LuaLaTeX (px)</th><th>Local (px)</th><th>Δ (px)</th></tr>
          </thead>
          <tbody>
            {Array.from({ length: Math.max(lines.length, local.length) }, (_, i) => {
              const tex = lineText(sample, lines, i);
              const kp = lineText(sample, local, i);
              const same = (lines[i - 1]?.[0] ?? 0) === (local[i - 1]?.[0] ?? 0) && lines[i]?.[0] === local[i]?.[0];
              return (
                <tr key={String(lines[i]?.[0]) + "/" + String(local[i]?.[0])} data-match={same}>
                  <th scope="row">{i + 1}</th>
                  <td>{same ? tex : <>TeX · {tex}<br />Local · {kp}</>}</td>
                  <td>{lines[i]?.[1].toFixed(4) ?? "—"}</td>
                  <td>{local[i]?.[1].toFixed(4) ?? "—"}</td>
                  <td>{same ? Math.abs(local[i][1] - lines[i][1]).toFixed(4) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function TeXReference({ load }: { load: Loader }): ReactNode {
  const [sample, setSample] = useState(reference.fixtures[0]);
  return (
    <section className="lab-section tex-study" id="tex" aria-labelledby="tex-heading">
      <div className="section-heading">
        <div>
          <span className="section-number">Layout reference / {reference.engine}</span>
          <h2 id="tex-heading">How close to TeX?</h2>
        </div>
        <p>
          LuaLaTeX chose the reference breaks offline. The local solver runs here
          in TeX mode with the same fonts and widths. Select a sample, then a column width.
        </p>
      </div>
      <div className="tex-tabs" role="group" aria-label="TeX sample">
        {reference.fixtures.map((item) => (
          <button type="button" key={item.label} aria-pressed={item === sample} onClick={() => setSample(item)}>
            {item.label}
          </button>
        ))}
      </div>
      <Suspense fallback={<p>Shaping the sample…</p>}>
        <Measurements sample={sample} load={load} />
      </Suspense>
      <p className="tex-note">
        The table reports natural advances before justification. Browser rounding can still affect painted text. The reference uses French spacing, a tolerance of 10,000,
        no indentation and no font expansion. Run <code>pnpm test:tex</code> to check the full set.
      </p>
    </section>
  );
}
