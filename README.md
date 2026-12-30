# knuth-plass-wrap

Knuth–Plass line breaking for the web, with a TeX profile tested against LuaLaTeX.

Chooses line breaks across a whole paragraph using the algorithm behind TeX. Measure CSS font stacks in the browser or use a [local fork of HarfRust](crates/harfrust-lite) compiled to WebAssembly for supplied files. The default build includes HarfRust’s script shapers and Apple font support. Layout is horizontal.

## Features

- **TeX profile** — opt into TeX badness, fitness classes, demerits and space shrink on plain or styled text
- **Optimal line breaking** — Knuth-Plass dynamic programming minimises total paragraph demerits
- **Font measurement** — browser-selected fonts and fallback glyphs, or registered font bytes in WASM
- **Optical margins** — optional hanging punctuation in rich HTML, React and styled runs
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
and WASM load. The browser enhancement APIs are available from version 2.1.0.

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

Use plain horizontal text in a block with normal spacing and
`white-space: normal` or `pre-line`. Left-to-right text can mix supported
scripts, such as Latin and Devanagari, when the font covers both.
For Arabic or Hebrew, set `dir="rtl"` and the correct `lang`. The adapter leaves inline markup,
editable content, unsupported scripts, missing glyphs and unfit lines in
native layout. The browser also keeps native text if a font or dictionary
fails to load. Call `refresh()` after changing the language or font stretch,
or to retry a failed dictionary. Copying a selection within one enhanced paragraph preserves
the source text and removes generated hyphens. See the
[browser findings and scope](docs/BROWSER_RENDERING.md).

### Rich HTML

Use `enhanceRichParagraph` on a paragraph you already own. The HTML remains
readable while the font and WASM load. A link that wraps onto three lines
still has one DOM node, focus target and set of event listeners.
Calling `enhanceRichParagraph(element)` without font options uses the
existing CSS stack, including per-glyph fallback. This also works for
paragraphs containing just text.

```js
import { enhanceRichParagraph } from "knuth-plass-wrap";

const story = enhanceRichParagraph(document.querySelector("#story"), {
  opticalMargin: true,
});
await story.ready;
```

For exact file selection and width-axis control, supply the fonts instead.
Here the body can expand and contract while the code stays fixed.

```html
<p id="story" lang="en" style="font: 18px/1.55 Article, serif">
  Read the <a href="/paper">original paper on line breaking</a> with
  <em>emphasis</em> and <code style="font-family: Mono; white-space: nowrap">inline code</code>.
</p>
```

```js
import { enhanceRichParagraph } from "knuth-plass-wrap";

const paragraph = enhanceRichParagraph(document.querySelector("#story"), {
  font: "/fonts/RobotoFlex-VariableFont.ttf",
  hz: { min: 96, max: 104 },
  opticalMargin: 0.8,
  fonts: [{ family: "Mono", source: "/fonts/DMMono-Regular.ttf" }],
  hyphenate: true,
  tracking: 0.015,
  spacing: { pull: 0.7 },
  lastLineMinWidth: 0.33,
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
defaults to `normal`. Families are tried in CSS order. A matching entry takes
precedence over the shorthand for the primary family. Unregistered or
unavailable families can fall through to the next registered face. Each source accepts a URL or `ArrayBuffer` containing
TTF, OTF or WOFF2. Only faces used in the paragraph load.

Use `measurement: "browser"` to select CSS measurements explicitly, even
when a shared options object supplies font files. This mode preserves CSS
features and variations and leaves font width under CSS control. Use
`measurement: "font"` to require a registered face. This is the default
when supplying files. A registered face with missing glyphs triggers native
wrapping for the paragraph.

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

Both rich adapters support horizontal inline prose with normal HTML
whitespace, explicit nowrap scopes, `<br>`, `<wbr>` and soft hyphens.
They can hyphenate words that cross links or other inline elements when
all parts share a language and allow automatic breaks. They also account
for sliced padding and borders. ICU finds line breaks in Chinese, Japanese
and Korean and word boundaries in Thai, Lao, Khmer and Myanmar text.
Indic scripts, Arabic and Hebrew can use supplied files or browser measurement. Set `dir="rtl"` for Arabic or Hebrew and specify
the appropriate `lang`. Mixed-direction
text, unsupported content and geometry mismatches use native wrapping.
Try the [typography lab](https://knuth-plass-wrap.current.space/#typography).
See the [support boundaries and verification rules](docs/BROWSER_RENDERING.md#rich-paragraphs).

### Choosing the layout settings

Pass `profile: "tex"` to `layoutParagraph`, `layoutParagraphWithFont`,
`layoutRuns` or either HTML adapter. In React use `profile="tex"` on
`KnuthPlassWrap` or `KnuthPlassParagraph`. The hook takes the same option.
This selects integer TeX badness and fitness thresholds, classic demerits,
one-third shrink and no extra last-word or similarity penalty. It keeps
automatic hyphenation opt-in. The default `"web"` profile uses a 20% shrink
limit and discourages isolated final words.

These additional options work with `layoutRuns`, `enhanceRichParagraph`
and `KnuthPlassParagraph`. They can change breaks from the reference profile.

| Option | Default | Effect |
| --- | --- | --- |
| `hyphenate` | `false` | Use each run’s language. HTML adapters load available dictionaries. Headless callers preload them. |
| `spacing.stretch` | `0.5` | Positive stretch scale for scoring spaces. Loose lines may exceed it. |
| `spacing.shrink` | `0.2` web, `1/3` TeX | Maximum compression fraction from 0 to 1. |
| `spacing.pull` | `0` | Move wider gaps toward the first interword space by this fraction from 0 to 1 before fitting. |
| `opticalMargin` | `false` | Hang selected punctuation beyond the logical edges. Set `true` for full strength or a fraction from 0 to 1. |
| `hz` | off | Absolute `{ min, max }` coordinates around the run’s width, usually 100. Only registered fonts with a `wdth` axis vary. |
| `tracking` | `0` | Maximum absolute letter-spacing adjustment in em, up to `0.05`. |
| `lastLineMinWidth` | `0` | Soft target for final-line fill from 0 to 1. |

To reproduce the reference, leave the additional fitting controls at their
defaults. See [TeX reference and web comparisons](docs/BROWSER_RENDERING.md#tex-reference)
for the exact parameters, measurements and browser limitations.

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
  ], { lineWidth: 320, profile: "tex" });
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
hyphen. `naturalWidth` includes any chosen mark and fixed inline edges.
Use `fontStretch` for the selected `wdth` coordinate and `tracking` in em.
Apply `gapAdjustment` to each retained space and `interCharacterSpacing`
after each eligible East Asian fragment, both in CSS px. A `"unicode"`
break draws no hyphen. `minGapWidth` is the compression floor.
The fitted measure is `naturalWidth + adjustment - opticalStart - opticalEnd`.
Check `missingGlyphs` and `overfull` on every line before painting.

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

### Loading dictionaries

The HTML and React adapters request available dictionaries when
`hyphenate` is enabled. For headless layout, preload the languages once
per WASM module. Resizing, changing fonts and switching back to a loaded
language require no further dictionary downloads.

```ts
import { init, loadHyphenationLangs } from "knuth-plass-wrap/core";

await init();
await loadHyphenationLangs(["en-US", "en-GB", "fi"]); // en.bin and fi.bin
```

In Node, use `await initNode(undefined, { hyphenationLangs: ["en", "fi"] })`.
Repeated calls reuse the initialized module and loaded dictionaries.

- The shaper receives the original tag. Hyphenation prefers an installed
  exact tag, then its primary language. Case and the choice of `-` or `_`
  do not affect matching. `hasHyphenationData(tag)` checks the exact key.
- The bundled files cover `cs da de el en es fi fr hu it nl no pl pt ru sv tr`.
  Norwegian `nb` and `nn` fall back to `no`, following
  [Hypher’s language table](https://github.com/typst/hypher/blob/d81cc506416bffef2a75ee2dc969d4b41bc36613/src/lang.rs#L103-L105).
  Automatic adapters skip unsupported languages and keep authored breaks.
  Explicit requests for unavailable bundled files reject.
- A custom `baseUrl` or Node `hyphenationDir` uses the supplied tag as the
  filename, including case. Concurrent requests for different URLs for
  the same key reject the conflicting request. To replace installed data,
  call `loadHyphenationData(tag, bytes)`. The loader validates the trie
  before replacing it. A late download cannot overwrite an explicit install.
  Mounted HTML and React layouts using that dictionary update automatically.
- The engine can match decomposed accents such as the two dots in Finnish
  `ä` against composed dictionary entries. Source text and UTF-16 offsets
  keep the original spelling.
- Call `refresh()` on either HTML adapter to retry a dictionary download.
  For a failed font download, refresh a rich paragraph or reattach a
  plain one. React components can retry on remount.

### `layoutParagraph(fontData, options): Line[] | HzLine[]`

Lay out a paragraph. The entire pipeline — measurement, tokenisation, hyphenation, optimal breaking, and line construction — runs in a single WASM call.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `text` | `string` | required | Paragraph text |
| `profile` | `"web"` or `"tex"` | `"web"` | Line scoring and space shrink defaults |
| `fontSize` | `number` | required | Font size in CSS px |
| `lineWidth` | `number` | required | Target line width in CSS px |
| `fontWeight` | `number` | `400` | Font weight (variable font axis) |
| `fontStretch` | `number` | `100` | Starting `wdth` coordinate as a percentage of normal |
| `liga` | `boolean` | `true` | Standard ligatures |
| `opsz` | `number` | `fontSize` | Optical sizing axis value (0 = disabled) |
| `ital` | `number` | `0` | Italic/slant axis (e.g. 12 for 12° slant) |
| `hyphenate` | `boolean` | `false` | Automatic hyphenation |
| `lang` | `string` | `"en"` | Shaping language. Hyphenation checks an installed exact key and then the primary language, such as `en` for `en-US` |
| `dir` | `"auto" \| "ltr" \| "rtl"` | `"auto"` | Shaping direction for horizontal text |
| `writingMode` | `"horizontal-tb" \| "vertical-rl" \| "vertical-lr"` | `"horizontal-tb"` | Writing-mode metadata. Optimization is currently horizontal-width based |
| `similarityDemerits` | `number` | `2000` | Penalty for adjacent lines with different tightness (0 = disabled) |
| `hz` | `{ min, max }` | — | Hz justification `wdth` axis range |

### `registerLayoutFont(fontData): number`

Register font bytes once in the WASM engine and reuse the returned handle for repeated layouts. This avoids copying font bytes into WASM on every call and lets the shaping cache persist across calls. Each handle owns bounded caches of measurements, HarfRust shaping plans and font instances. Alternating languages and directions preserves other entries. Unregister the handle when you finish using the font.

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
| `profile` | `"web"` or `"tex"` | `"web"` | Line scoring and space shrink defaults |
| `fontSize` | `number` | required | Font size in CSS px |
| `lineWidth` | `number` | container width | Target line width in CSS px |
| `fontData` | `ArrayBuffer` | — | Raw TTF/OTF font binary |
| `fontUrl` | `string` | — | URL to font file (fetched and cached) |
| `fontDataMap` | `Record<number, ArrayBuffer>` | — | Weight-keyed binaries for static font families |
| `fontFamily` | `string` | — | CSS font-family (when managing `@font-face` yourself) |
| `fontWeight` | `number` | `400` | CSS font-weight / variable font axis |
| `fontStyle` | `string` | `"normal"` | CSS font-style |
| `fontStretch` | `string` or `number` | `"100%"` | CSS stretch keyword, percentage or numeric `wdth` coordinate for shaping and painting |
| `lineHeight` | `number` | `1.6` | Line height multiplier |
| `color` | `string` | `"#2a2623"` | Text colour |
| `liga` | `boolean` | `true` | Standard ligatures |
| `opticalSizing` | `"auto" \| "none" \| number` | `"auto"` | Optical sizing |
| `hyphenate` | `boolean` | `false` | Automatic hyphenation |
| `lang` | `string` | `"en"` | Shaping language and dictionary selection |
| `dir` | `"auto" \| "ltr" \| "rtl"` | `"auto"` | Shaping direction for horizontal text |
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
| `profile` | `"web"` or `"tex"` | `"web"` | Line scoring and space shrink defaults |
| `fontData` | `ArrayBuffer \| null` | required | Font binary (null while loading) |
| `fontSize` | `number` | required | Font size in CSS px |
| `lineWidth` | `number` | required | Target line width in CSS px |
| `fontWeight` | `number` | `400` | Font weight |
| `fontStretch` | `number` | `100` | Starting width as a percentage of normal |
| `ital` | `number` | `0` | Italic slant in degrees |
| `liga` | `boolean` | `true` | Ligatures |
| `opsz` | `number` | `fontSize` | Optical sizing (0 = disabled) |
| `hyphenate` | `boolean` | `false` | Hyphenation |
| `lang` | `string` | `"en"` | Shaping language and dictionary selection |
| `dir` | `"auto" \| "ltr" \| "rtl"` | `"auto"` | Shaping direction for horizontal text |
| `writingMode` | `"horizontal-tb" \| "vertical-rl" \| "vertical-lr"` | `"horizontal-tb"` | Writing-mode metadata |
| `similarity` | `boolean` | `true` | Similarity demerits |
| `hz` | `{ min, max }` | — | Hz justification range |

### Font Registration Utilities

When you provide `fontData` or `fontUrl` without a `fontFamily`, the component automatically registers a scoped face using the same bytes that HarfRust shapes.

Active React and HTML views share the download and WOFF2 decode for the
same URL. Pass the same immutable `ArrayBuffer` to share a font supplied
as bytes. Different CSS styles can share the WASM font while keeping
separate browser faces. The last view releases its handle and scoped
faces. The explicit registrations below last for the page.

```ts
import { registerFontBinary, registerFontBinaryMap } from "knuth-plass-wrap/core";

// Single variable font
const { name, ready } = registerFontBinary("MyFont", arrayBuffer);
await ready;

// Static font family (multiple weights)
const family = registerFontBinaryMap("MyFont", [
  { binary: regular, weight: 400 },
  { binary: bold, weight: 700 },
]);
await family.ready;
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

For a custom DOM renderer, use `Object.assign(element.style, lineStyle(line, opsz, liga, ital))`
from the core entry point. Set the same font face, size, weight and target
width used for shaping. The headless APIs preserve mandatory breaks and
collapse ordinary horizontal whitespace. A hard break ends justification
even when more lines follow. The final line alone has `last: true`.

## Hz Justification

Choose an absolute range that includes the starting `fontStretch`. For
example, use `{ min: 70, max: 80 }` around a starting width of 75. The
engine limits the range to the font’s actual axis and keeps the selected
width fixed when the range excludes it.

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
pnpm compare:justif # Compare rich HTML over 15 widths in three browsers after building the demo
pnpm exec playwright install chromium firefox webkit
KP_TEST_PREVIEW=1 pnpm test:e2e:pw  # Check the built site and its WASM assets
pnpm build:package # Build library (WASM + ESM + CJS + types)
pnpm test:package  # Exercise built ESM and CommonJS exports
pnpm test:tex      # Check the package against recorded LuaLaTeX output
pnpm test:tex --sweep # Compare intermediate widths with a local LuaLaTeX installation
pnpm test:harfbuzz # Compare packaged plain and styled advances to the local hb-shape CLI
pnpm reference:tex --check # Regenerate reference data in memory and check it against the repository
pnpm test:consumer # Bundle a React app and verify rendered lines in Chromium
pnpm test:rich     # Hydrate and reflow semantic HTML in all three browser engines
pnpm test:metrics  # Check advances and source ranges across all fixture fonts
pnpm test:browser --all # Verify website rendering in Chromium, Firefox and WebKit
pnpm lint          # Run ESLint
pnpm test          # Run Rust tests
```

The demo and library builds each replace `dist/`. Run the matching tests
before switching builds.

## License and attribution

The project uses the [MIT license](LICENSE). The WASM engine incorporates
[HarfRust 0.16.2](https://github.com/harfbuzz/harfrust) with optional script
shapers and [Hypher 0.1.8](https://github.com/typst/hypher) with runtime
dictionary loading. The 17 dictionaries retain their individual licenses.
Keep `dist/wasm/THIRD_PARTY_NOTICES.txt` and `dist/wasm/woff2-LICENSE.txt`
with redistributed assets. The [notices](https://github.com/currentspace/knuth-plass-wrap/blob/main/public/THIRD_PARTY_NOTICES.txt)
include the Rust dependencies, Unicode data, WOFF2 decoder and pattern credits.

The comparison site also uses [Justif](https://github.com/lyallcooper/justif)
and [Google Fonts](https://github.com/currentspace/knuth-plass-wrap/blob/main/fonts/OFL.txt).
After changing dependencies, build WASM and run `node scripts/generate-notices.mjs`.
Use `--check` to verify the committed notices without changing them.
