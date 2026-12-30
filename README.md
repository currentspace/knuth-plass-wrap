# knuth-plass-wrap

TeX-quality Knuth-Plass line breaking for the web, powered by HarfBuzz WASM.

Chooses line breaks across a whole paragraph using the algorithm behind TeX. Word measurement uses a [local fork of HarfRust](crates/harfrust-lite) compiled to WebAssembly. The default build targets horizontal text and omits specialized script shapers. Test your fonts and scripts in the browsers you support.

## Features

- **Optimal line breaking** — Knuth-Plass dynamic programming minimises total paragraph demerits
- **Font measurement** — shapes glyphs in WASM using your font bytes
- **Unicode-aware breaks** — ICU4X/UAX #14 line break opportunities for multilingual text
- **Hyphenation** — automatic hyphenation (17 languages) via language-specific tries
- **Hz justification** — micro-adjusts the font's `wdth` axis per-line for tighter composition
- **Variable font support** — `wght`, `opsz`, `ital`/`slnt`, `wdth` axes
- **Rich paragraphs** — preserve links and emphasis, shape multiple fonts and verify rendered lines in the browser
- **React 19** — `use()` + Suspense for zero-effect async loading
- **Headless hook** — `useKnuthPlassWrap` returns lines for custom rendering
- **Vanilla JS** — `init()` + `layoutParagraph()` works without React
- **Tree-shakeable** — core APIs at the root / `knuth-plass-wrap/core`, React at `knuth-plass-wrap/react`
- **Reusable font handles** — register a font once for repeated layout calls
- **WOFF2** — the React component decodes compressed `fontUrl` responses on demand. For binary inputs, call `await ensureRawFont(arrayBuffer)` before layout.

## Installation

```bash
npm install knuth-plass-wrap
# or
pnpm add knuth-plass-wrap
```

## Quick Start

### Enhance an existing paragraph

Keep the original text in the page so it remains readable while the font
and WASM load. This API is available in the local build. Install a tarball
from `pnpm build:package` followed by `npm pack` to try it before release.

```html
<p id="intro" lang="en-US" style="font: 18px/1.55 serif; max-width: 36em; overflow-wrap: anywhere">
  A good measure makes it easier to follow a line of text and find the start
  of the next one. Changing the width of this column will recompose the paragraph.
</p>
```

```js
import { enhanceParagraph } from "knuth-plass-wrap";

const paragraph = enhanceParagraph(document.querySelector("#intro"), {
  font: "/fonts/Literata.woff2",
  hyphenate: true,
});
await paragraph.ready;
console.log(paragraph.status, paragraph.reason);

// Call paragraph.refresh() after changing typography without changing width.
// Call paragraph.destroy() when the view unmounts.
```

The adapter reads the content width, font size, weight and language. It
observes width changes, shares the loaded face and WASM handle among active
paragraphs, and restores the original nodes on teardown. Use the same font
URL across paragraphs. A supplied `ArrayBuffer` also works. With no bundler,
serve the complete `dist/` directory and import from `/dist/core.js`.

Use plain horizontal, left-to-right text in a block with normal spacing
and `white-space: normal` or `pre-line`. The adapter leaves inline markup,
editable content, unsupported scripts, missing glyphs and unfit lines in
native layout. The browser also keeps native text if a font or dictionary
fails to load. Copying a selection within one enhanced paragraph preserves
the source text and removes generated hyphens. See the
[browser findings and scope](docs/BROWSER_RENDERING.md).

### Rich HTML

Use `enhanceRichParagraph` on a paragraph you already own. The HTML remains
readable while the font and WASM load. A link that wraps onto three lines
still has one DOM node, focus target and set of event listeners.

```html
<p id="story" lang="en" style="font: 18px/1.55 Article, serif">
  Read the <a href="/paper">original paper on line breaking</a> with
  <em>emphasis</em> and <code style="font-family: Mono; white-space: nowrap">inline code</code>.
</p>
```

```js
import { enhanceRichParagraph } from "knuth-plass-wrap";

const paragraph = enhanceRichParagraph(document.querySelector("#story"), {
  font: "/fonts/SourceSans3[wght].ttf",
  fonts: [{ family: "Mono", source: "/fonts/DMMono-Regular.ttf" }],
});

await paragraph.ready;
if (paragraph.reason) console.info(paragraph.reason.code, paragraph.reason.message);
// await paragraph.refresh() after a theme or typography change.
// paragraph.destroy() before replacing the paragraph or navigating away.
```

`font` supplies one file for the root family. Use a variable font for multiple
weights. The browser can synthesize emphasis when a separate italic face
is unavailable. For exact face selection, provide `fonts` entries with
`family`, `source`, and optional `weight`, `style` and `stretch`. A weight or
stretch can be a number or an inclusive pair such as `[200, 900]`. Style
defaults to `normal`. The first match for the first computed family wins
over the shorthand. Each source accepts a URL or `ArrayBuffer` containing
TTF, OTF or WOFF2. Only faces used in the paragraph load.

The controller exposes `status`, `reason`, and the current `layout` when
enhanced. It follows content-box width changes. A source edit stops the
HTML controller and preserves your edit. Create a new controller for the
new content. Reserve `data-kp-*` attributes for the library.

### Rich paragraphs in React 19

```tsx
import { KnuthPlassParagraph } from "knuth-plass-wrap/react";

const fonts = [
  { family: "Article", source: "/fonts/Article-Regular.woff2", weight: 400 },
  { family: "Article", source: "/fonts/Article-Bold.woff2", weight: 700 },
  { family: "Article", source: "/fonts/Article-Italic.woff2", style: "italic" },
] as const;

export function Article() {
  return (
    <KnuthPlassParagraph fonts={fonts} style={{ fontFamily: "Article, serif" }}>
      Read the <a href="/paper">original paper</a> with <em>real emphasis</em>
      {" "}and a <strong>warning</strong>.
    </KnuthPlassParagraph>
  );
}
```

The component renders a semantic `<p>` on the server and hydrates the same
inline tree. No Suspense boundary is required. Omit `lineWidth` for fluid
layout. Inspect `data-kp-status` (`loading`, `enhanced`, `native`),
`data-kp-reason` and `data-kp-message` on the paragraph for diagnostics.

Both rich adapters support horizontal LTR inline prose with normal HTML
whitespace, explicit nowrap scopes, `<br>`, `<wbr>` and soft hyphens.
Unsupported content, missing glyphs and browser layout mismatches fall back
to native wrapping for the whole paragraph. Automatic dictionary hyphenation
and per-line width-axis adjustment are available on the plain-text path.
See the [support boundaries and verification rules](docs/BROWSER_RENDERING.md#rich-paragraphs).

### Styled runs without a DOM

```ts
import { init, layoutRuns, registerLayoutFont, unregisterLayoutFont } from "knuth-plass-wrap";

await init();
const response = await fetch("/fonts/SourceSans3[wght].ttf");
if (!response.ok) throw new Error("Unable to load font");
const font = registerLayoutFont(await response.arrayBuffer());
try {
  const result = layoutRuns([
    { id: "intro", text: "Read the ", font, fontSize: 18 },
    { id: "link", text: "original paper", font, fontSize: 18, fontWeight: 700 },
    { id: "line", break: "hard" },
    { id: "note", text: "Part two", font, fontSize: 15, nowrap: true },
  ], { lineWidth: 320 });
  console.log(result.lines, result.fragments, result.breaks);
} finally {
  unregisterLayoutFont(font);
}
```

Use a unique ID for every text or break run. Break runs accept `"hard"`
and `"wbr"`. Each line indexes a half-open range of fragments. Each fragment
has a run ID, UTF-16 start and exclusive end in the original run, a line
index, font stretch, natural trailing gap width and a signed pixel adjustment.
Each chosen break records its source position, kind and whether to draw a
hyphen. Check `missingGlyphs` and `overfull` on every line before painting.

### Plain text in React

```tsx
import { Suspense } from "react";
import { KnuthPlassWrap } from "knuth-plass-wrap/react";

function Article() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <KnuthPlassWrap
        text="The problem of breaking a paragraph into lines of approximately equal length has been important since the invention of movable type."
        fontUrl="/fonts/Literata[opsz,wght].ttf"
        fontSize={17}
        hyphenate
      />
    </Suspense>
  );
}
```

The component suspends while the WASM module and font load. Omit `lineWidth`
to follow the container or pass a fixed width in CSS pixels. It renders a
div per line, uses the engine's compression and lets CSS expand shorter
lines. Failed assets and missing font inputs show the source or your
`fallback`. Inspect `data-kp-status` and `data-kp-message` on the wrapper.
Use the paragraph adapter for source-preserving copy.

### Headless Hook

Use `useKnuthPlassWrap` when you need custom rendering (canvas, SVG, etc.):

```tsx
import { useKnuthPlassWrap } from "knuth-plass-wrap/react";

function CustomRenderer({ fontData }: { fontData: ArrayBuffer }) {
  const { lines } = useKnuthPlassWrap({
    text: "Your paragraph text here…",
    fontData,
    fontSize: 16,
    lineWidth: 500,
  });

  return (
    <div>
      {lines.map((line, i) => (
        <div key={i}>{line.text}</div>
      ))}
    </div>
  );
}
```

### Vanilla JS (No React)

```ts
import { init, layoutParagraph } from "knuth-plass-wrap/core";

await init();

const fontData = await fetch("/fonts/Inter[opsz,wght].ttf").then(r => r.arrayBuffer());
const lines = layoutParagraph(fontData, {
  text: "Your paragraph text…",
  fontSize: 16,
  lineWidth: 400,
});

for (const line of lines) {
  console.log(line.text);
}
```

## API Reference

### `init(input?): Promise<void>`

Initialise the WASM module. Must be called before `layoutParagraph` or `measureWord`. The component and hook call this automatically.

```ts
// Default — loads .wasm from the package directory
await init();

// Custom URL (self-hosted, CDN, etc.)
await init("https://cdn.example.com/kp_break_wasm_bg.wasm");

// Fetch response
await init(fetch("/my-path/kp_break_wasm_bg.wasm"));
```

### `layoutParagraph(fontData, options): Line[] | HzLine[]`

Lay out a paragraph. The entire pipeline — measurement, tokenisation, hyphenation, optimal breaking, and line construction — runs in a single WASM call.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `text` | `string` | required | Paragraph text |
| `fontSize` | `number` | required | Font size in CSS px |
| `lineWidth` | `number` | required | Target line width in CSS px |
| `fontWeight` | `number` | `400` | Font weight (variable font axis) |
| `liga` | `boolean` | `true` | Standard ligatures |
| `opsz` | `number` | `fontSize` | Optical sizing axis value (0 = disabled) |
| `ital` | `number` | `0` | Italic/slant axis (e.g. 12 for 12° slant) |
| `hyphenate` | `boolean` | `false` | Automatic hyphenation |
| `lang` | `string` | `"en"` | Shaping language. Hyphenation checks an installed exact key and then the primary language, such as `en` for `en-US` |
| `dir` | `"auto" \| "ltr" \| "rtl"` | `"auto"` | Text direction metadata |
| `writingMode` | `"horizontal-tb" \| "vertical-rl" \| "vertical-lr"` | `"horizontal-tb"` | Writing-mode metadata. Optimization is currently horizontal-width based |
| `similarityDemerits` | `number` | `2000` | Penalty for adjacent lines with different tightness (0 = disabled) |
| `hz` | `{ min, max }` | — | Hz justification `wdth` axis range |

### `registerLayoutFont(fontData): number`

Register font bytes once in the WASM engine and reuse the returned handle for repeated layouts. This avoids copying font bytes into WASM on every call and lets the shaping cache persist across calls. Unregister the handle when you finish using the font.

```ts
import {
  init,
  registerLayoutFont,
  layoutParagraphWithFont,
  unregisterLayoutFont,
} from "knuth-plass-wrap/core";

await init();
const handle = registerLayoutFont(fontData);
const lines = layoutParagraphWithFont(handle, {
  text: "Repeated layout work…",
  fontSize: 16,
  lineWidth: 400,
});
unregisterLayoutFont(handle);
```

### `measureWord(fontData, fontSize, word, ...): number`

Measure the advance width of a single word using HarfBuzz shaping. Useful for debugging or building custom layout logic.

### `KnuthPlassWrap` (React Component)

Must be wrapped in a `<Suspense>` boundary.

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `text` | `string` | required | Paragraph text |
| `fontSize` | `number` | required | Font size in CSS px |
| `lineWidth` | `number` | container width | Target line width in CSS px |
| `fontData` | `ArrayBuffer` | — | Raw TTF/OTF font binary |
| `fontUrl` | `string` | — | URL to font file (fetched and cached) |
| `fontDataMap` | `Record<number, ArrayBuffer>` | — | Weight-keyed binaries for static font families |
| `fontFamily` | `string` | — | CSS font-family (when managing `@font-face` yourself) |
| `fontWeight` | `number` | `400` | CSS font-weight / variable font axis |
| `fontStyle` | `string` | `"normal"` | CSS font-style |
| `fontStretch` | `string` | `"100%"` | CSS font-stretch |
| `lineHeight` | `number` | `1.6` | Line height multiplier |
| `color` | `string` | `"#2a2623"` | Text colour |
| `liga` | `boolean` | `true` | Standard ligatures |
| `opticalSizing` | `"auto" \| "none" \| number` | `"auto"` | Optical sizing |
| `hyphenate` | `boolean` | `false` | Automatic hyphenation |
| `lang` | `string` | `"en"` | Language metadata |
| `dir` | `"auto" \| "ltr" \| "rtl"` | `"auto"` | Text direction metadata |
| `writingMode` | `"horizontal-tb" \| "vertical-rl" \| "vertical-lr"` | `"horizontal-tb"` | Writing-mode metadata |
| `similarity` | `boolean` | `true` | Similarity demerits |
| `hz` | `{ min, max }` | — | Hz justification `wdth` range |
| `className` | `string` | — | Container CSS class |
| `style` | `CSSProperties` | — | Container inline styles |
| `fallback` | `ReactNode` | — | Replacement for unavailable layout. Use Suspense for resource loading |

### `useKnuthPlassWrap(options): { lines, isLoading }`

Headless hook for custom rendering. Same WASM engine, you control the DOM.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `text` | `string` | required | Paragraph text |
| `fontData` | `ArrayBuffer \| null` | required | Font binary (null while loading) |
| `fontSize` | `number` | required | Font size in CSS px |
| `lineWidth` | `number` | required | Target line width in CSS px |
| `fontWeight` | `number` | `400` | Font weight |
| `liga` | `boolean` | `true` | Ligatures |
| `opsz` | `number` | `fontSize` | Optical sizing (0 = disabled) |
| `hyphenate` | `boolean` | `false` | Hyphenation |
| `lang` | `string` | `"en"` | Language metadata |
| `dir` | `"auto" \| "ltr" \| "rtl"` | `"auto"` | Text direction metadata |
| `writingMode` | `"horizontal-tb" \| "vertical-rl" \| "vertical-lr"` | `"horizontal-tb"` | Writing-mode metadata |
| `similarity` | `boolean` | `true` | Similarity demerits |
| `hz` | `{ min, max }` | — | Hz justification range |

### Font Registration Utilities

When you provide `fontData` or `fontUrl` without a `fontFamily`, the component automatically registers the font binary as a scoped `@font-face` so the browser renders with the exact same bytes HarfBuzz shaped.

```ts
import { registerFontBinary, registerFontBinaryMap } from "knuth-plass-wrap/core";

// Single variable font
const { name, ready } = registerFontBinary("MyFont", arrayBuffer);
await ready;

// Static font family (multiple weights)
const { name, ready } = registerFontBinaryMap("MyFont", [
  { binary: regular, weight: 400 },
  { binary: bold, weight: 700 },
]);
await ready;
```

## Line Data

Each line returned by `layoutParagraph` or `useKnuthPlassWrap` has:

```ts
interface Line {
  text: string;         // Exact text to render for this line
  segments: string[];   // Text segments used by the layout engine
  words: string[];      // Whitespace-split compatibility field
  widths: number[];     // Per-segment widths in px
  boxW: number;         // Total segment width (excluding inter-segment glue)
  spaceWidth: number;   // Natural inter-word space width
  naturalWidth: number; // Whole line shaped at its final axes
  wordSpacing: number;  // CSS px, zero or negative
  missingGlyphs: boolean;
  overfull: boolean;
  sourceStart: number;  // UTF-16 offsets include discarded separators
  sourceEnd: number;    // Exclusive
  breakKind: "space" | "opportunity" | "hyphen" | "soft-hyphen" | "hard" | "end";
  last: boolean;        // True for the last line (left-aligned)
}

interface HzLine extends Line {
  wdth: number;         // CSS font-variation-settings 'wdth' value (100 = normal)
}
```

For a custom DOM renderer, use `Object.assign(element.style, lineStyle(line, opsz, liga))`
from the core entry point. Set the same font face, size, weight and target
width used for shaping. The headless APIs preserve mandatory breaks and
collapse ordinary horizontal whitespace. A hard break ends justification
even when more lines follow. The final line alone has `last: true`.

## Hz Justification

When the font supports a `wdth` variation axis, Hz justification micro-adjusts the font width per-line to achieve tighter composition — the same technique used by Adobe InDesign and Hermann Zapf's Hz-program.

```tsx
<KnuthPlassWrap
  text={text}
  fontUrl="/fonts/RobotoFlex-VariableFont.ttf"
  fontSize={16}
  lineWidth={400}
  hz={{ min: 95, max: 105 }}
/>
```

## Browser Support

The browser package uses modern JavaScript modules, `WebAssembly` and `fetch`. Scoped font registration also requires the `FontFace` API. The React entry point requires React 19.

## CDN Usage

```html
<script type="module">
  import { init, layoutParagraph } from "https://esm.sh/knuth-plass-wrap/core";

  await init("https://esm.sh/knuth-plass-wrap/wasm/kp_break_wasm_bg.wasm");

  const fontData = await fetch("/fonts/MyFont.ttf").then(r => r.arrayBuffer());
  const lines = layoutParagraph(fontData, {
    text: "Your text here…",
    fontSize: 16,
    lineWidth: 400,
  });
</script>
```

## Development

CI uses Node.js 26, the pnpm version in `package.json`, stable Rust with
`wasm32-unknown-unknown`, and wasm-pack 0.15.2. The demo pins Justif as a
development dependency. The library has no runtime dependency on Justif.
The package includes a lazy WOFF2 decoder and its license in `dist/wasm/`.
Keep that directory alongside the JS modules when self-hosting.

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.2 --locked
pnpm install --frozen-lockfile
pnpm build:wasm    # Build WASM (requires Rust + wasm-pack)
pnpm dev           # Start Vite dev server
pnpm build         # Build the comparison/demo site
pnpm exec playwright install chromium firefox webkit
KP_TEST_PREVIEW=1 pnpm test:e2e:pw  # Check the built site and its WASM assets
pnpm build:package # Build library (WASM + ESM + CJS + types)
pnpm test:package  # Exercise built ESM and CommonJS exports
pnpm test:consumer # Bundle a React app and verify rendered lines in Chromium
pnpm test:rich     # Hydrate and reflow semantic HTML in all three browser engines
pnpm test:metrics  # Check advances and source ranges across all fixture fonts
pnpm test:browser --all # Verify website rendering in Chromium, Firefox and WebKit
pnpm lint          # Run ESLint
pnpm test          # Run Rust tests
```

The demo and library builds each replace `dist/`. Run the matching tests
before switching builds.

## License

MIT
