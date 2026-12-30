import type { BrowserMeasure } from "./runs.js";

const properties = [
  "font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-kerning",
  "font-feature-settings", "font-optical-sizing", "font-variation-settings", "font-size-adjust",
  "font-variant-ligatures", "font-variant-caps", "font-variant-numeric", "font-variant-east-asian",
  "font-variant-position", "font-synthesis", "text-rendering", "direction",
];

interface BrowserFace {
  lang: string;
  css: string;
}

// Create a fresh style table on refresh. Keep advances across resizes, but
// never across font loads. Computed styles and language are part of the key.
export function browserMeasurements(cache: Map<string, number>, optical: boolean): {
  register(css: CSSStyleDeclaration, lang: string): number;
  measure: BrowserMeasure;
} {
  const faces: BrowserFace[] = [];
  function register(css: CSSStyleDeclaration, lang: string) {
    const style = document.createElement("span").style;
    for (const name of properties) style.setProperty(name, css.getPropertyValue(name));
    const snapshot = style.cssText;
    const existing = faces.findIndex((f) => f.lang === lang && f.css === snapshot);
    if (existing >= 0) return existing;
    return faces.push({ css: snapshot, lang }) - 1;
  }

  const measure: BrowserMeasure = (units, styles) => {
    if (cache.size > 8192) cache.clear();
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;inset:0;visibility:hidden;contain:strict;pointer-events:none;overflow:hidden";
    host.setAttribute("aria-hidden", "true");
    const shadow = host.attachShadow({ mode: "closed" });
    const pending = new Map<string, HTMLElement>();
    function request(face: BrowserFace, text: string) {
      if (!text) return () => 0;
      const key = face.lang + "\n" + face.css + "\n" + text;
      if (!cache.has(key) && !pending.has(key)) {
        const node = document.createElement("span");
        // A blanket CSS reset can also reset the shaping locale in WebKit
        // and Blink, losing language-specific fallback and pair kerning.
        node.style.cssText = "display:block;letter-spacing:normal;word-spacing:normal;text-transform:none;text-indent:0;width:max-content;white-space:pre;visibility:hidden;" + face.css;
        node.lang = face.lang;
        node.textContent = text;
        shadow.appendChild(node);
        pending.set(key, node);
      }
      return () => cache.get(key) ?? 0;
    }

    let prefix = "";
    let previous = -1;
    let prior = () => 0;
    const records = units.map((unit, index) => {
      if (typeof unit.style !== "number") {
        previous = -1;
        return () => [0, 0, 0, 0, 0, 0];
      }
      // CSS face identity includes language and all shaping properties.
      // A change to nowrap or hyphenation alone preserves prefix context.
      const faceId = styles[unit.style].font;
      const face = faces[faceId];
      if (faceId !== previous || unit.leading) {
        prefix = "";
        prior = () => 0;
      }
      const before = prior;
      prefix += unit.text;
      const total = request(face, prefix);
      const marked = unit.opportunity === "hyphen" || unit.opportunity === "soft-hyphen";
      const markedWidth = request(face, marked ? prefix + "-" : "");
      const next = index + 1 < units.length ? units[index + 1] : undefined;
      // A retained space belongs to the preceding CSS span. The following
      // span gets its own word-spacing, which can interrupt kerning (e.g.
      // before "A" in Linux Chromium). Only join across a discretionary.
      const suffix = marked && typeof next?.style === "number" && styles[next.style].font === faceId && !next.leading && !unit.trailing
        ? next.text : "";
      const after = request(face, suffix);
      const pair = suffix ? prefix + suffix : "";
      const joined = request(face, unit.gap ? prefix + " " : pair);
      const chars = optical ? Array.from(unit.text) : [];
      const first = request(face, chars[0] ?? "");
      const last = request(face, chars[chars.length - 1] ?? "");
      previous = unit.gap || unit.trailing || unit.opportunity === "unicode" ? -1 : faceId;
      prior = total;
      return () => {
        const separate = total() + after();
        return [
          total() - before(),
          unit.gap ? Math.max(0, joined() - separate) : 0,
          marked ? markedWidth() - total() : 0,
          marked && suffix ? separate - joined() : 0,
          first(), last(),
        ];
      };
    });

    // Write all probes before the first layout read. Neither the authored
    // DOM nor the CSS font stack is replaced to acquire font bytes.
    if (pending.size) {
      document.body.appendChild(host);
      try {
        for (const [key, node] of pending) {
          const width = node.getBoundingClientRect().width;
          if (!Number.isFinite(width) || width < 0) throw new Error("Invalid browser advance");
          cache.set(key, width);
        }
      } finally {
        host.remove();
      }
    }
    return records.map((read) => read());
  };
  return { register, measure };
}
