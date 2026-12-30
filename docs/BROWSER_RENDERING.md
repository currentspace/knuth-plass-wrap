# Browser paragraph rendering

## Choosing a renderer

Use `enhanceParagraph(element, { font, hyphenate: true })` for existing
plain-text paragraphs. Keep the content in the HTML. Set the width, font
size, weight and line height in CSS. Use a fallback font with similar
metrics and `overflow-wrap: anywhere` for unusually long words. Supply a
URL or font bytes and reuse that same source for surrounding paragraphs.

The controller exposes `ready`, `status` and `reason`. It leaves the page
readable during loading and on failure. Call `refresh()` when changing
typography without resizing. Call `destroy()` before replacing the content
or unmounting the view. It releases the font handle, removes the scoped
face after the last user, and restores the original text nodes. For new
content create a new controller.

Use `KnuthPlassWrap` in React where the component owns its text. Omitting
`lineWidth` follows the content box. Components and the headless hook
can share a registered font after commit. Use `layoutParagraphWithFont`
directly for a custom renderer or a worker. Call `unregisterLayoutFont`
when the font is no longer needed.

## Rich paragraphs

Use `enhanceRichParagraph` for existing HTML or `KnuthPlassParagraph` for
React 19. See the [examples](../README.md#rich-html). Open
[the rich comparison](https://knuth-plass-wrap.current.space/?case=inline#live-lab).
Try changing the width and selecting part of the link.

### How layout works

1. Partition each text leaf into stable inline spans. A word and its
   trailing source whitespace normally share a span. React renders these
   spans on both the server and client. Existing HTML keeps its authored
   elements while the controller splits text nodes.
2. Read computed typography from the authored parents. Without font
   files, load the CSS fonts for the actual text and measure hidden spans
   in one batch. With files, share WASM handles for the selected faces.
3. Partition the styled runs at legal breaks. Browser measurement uses
   the same WASM partition before supplying advances. Adjacent pieces
   of a word share a shaping context when their settings match.
   Both paths use the same active-node search as plain text.
   The web profile assigns a penalty to the final ordinary space. A chosen space disappears
   from the line width. A chosen discretionary hyphen contributes its mark.
   Each retained gap stretches or shrinks in proportion to the advance of
   its own font. By default, the web profile allows 20% compression and
   the TeX profile allows one third. Optional tracking is a signed em
   value per line. The renderer scales it by each span’s own font size.
4. Update span styles in place. Selected source spaces can wrap, and
   unselected spaces use `white-space: nowrap`. The browser fragments the
   original link. No algorithmic line break adds a text character or a
   `<br>`. The renderer reserves up to 1/60 CSS px per adjusted space,
   capped at 0.25 px per line. With optical edges, variable widths or
   discretionary breaks, it can reserve up to 0.45 px across word spaces
   to absorb rounding. It preserves the compression floor and the chosen breaks.
   Emergency wrapping is suspended while a fitted layout is active.
5. Check the painted rectangles of every visible unit with a DOM Range.
   The line must occupy one row, advance below the previous row and match
   its predicted width within 1 CSS px. On mismatch, clear layout styles
   for the whole paragraph. For a small residual on a justified line,
   the renderer can first distribute up to 2 px across word spaces or
   adjustable East Asian character boundaries, with a
   cap of 0.5 px per gap and the same compression floor. It batches one
   correction and checks the result again. Measured widths never change
   the solver’s chosen breaks.

Set `hyphenate: true` to load available language dictionaries. The HTML
adapter reads the nearest `lang` and honors `hyphens: none` and
`white-space: nowrap`. The headless API uses preloaded dictionaries.
Missing dictionaries leave authored breaks available. An explicit
`refresh()` retries failed font and dictionary requests. Resize events
reuse successful loads without repeatedly requesting failed assets.
Installing or replacing the active dictionary updates mounted views.
The engine looks up a complete word across inline elements if every part
permits automatic breaks and uses the same language tag. A soft hyphen
or `<wbr>` takes priority. Accented letters can be composed for lookup
without changing the source string or its UTF-16 offsets.
The renderer uses stable syllable spans and an empty
`<wbr>` at the chosen opportunity. A CSS pseudo-element draws the mark.
Author soft hyphens stay in the source, with their browser-selected
display suppressed while enhanced.

Copying within one paragraph removes internal wrappers from the clipboard
HTML and retains the selected original text. An authored `<br>` contributes
a newline. The browser handles selections across paragraph boundaries.
The controller reacts to width changes and font loading. Call
`await controller.refresh()` after changing CSS without resizing. Call
`controller.destroy()` when removing the view. React manages cleanup itself.

### Choosing a measurement method

`enhanceRichParagraph(element)` and `<KnuthPlassParagraph>` use the
browser’s computed [font stack](https://www.w3.org/TR/css-fonts-4/#font-matching-algorithm)
when you supply no files. Set `measurement: "browser"` to request that
behavior explicitly. Probes preserve the language, direction, feature
settings, weight, width, size and variation settings of the surrounding
text. The gap measurement includes kerning between a word and its
trailing space. Measurements are cached by text and style across resizes
and invalidated on font loads. CSS fallback can vary by device and the
browser does not report missing glyphs to this path. Use a font stack
with coverage for the scripts you publish.

Supplying `font` or `fonts` selects registered files by default. This
mode uses the first available matching family in CSS order and shares
the file between shaping and painting. File-backed text requests
`text-rendering: geometricPrecision` so fractional glyph advances survive
font hinting on Linux. Missing glyphs in that face
trigger native wrapping. For repeatable headless layout use `layoutRuns`
with the same files and explicit style values.

### Optical margins and variable widths

`opticalMargin` is off by default. `true` enables the full punctuation
table and a number from 0 to 1 scales its effect. The solver discounts
a fraction of the edge glyph advance at each candidate break. For
example, opening quotes can hang by 65% of their advance and final
commas by 75%. The renderer leaves fixed padding and borders inside
the column and avoids pushing a short final line toward the far edge.
Leave room outside the measure for protruding marks. These are
advance-based heuristics. They do not measure ink outlines or reproduce
a font-specific microtype table. See also the
[CSS hanging punctuation model](https://www.w3.org/TR/css-text-3/#hanging-punctuation-property).

Set `hz: { min: 96, max: 104 }` to vary registered faces with a `wdth`
axis. The range is intersected with each face’s actual axis limits.
A static face or one whose starting width is outside that range stays
fixed. The solver uses measured endpoint advances to estimate available
stretch and shrink. It then shapes the selected instance again, refits
the remaining slack and checks for overflow. This costs extra shaping
work. Browser measurement preserves authored CSS widths and ignores `hz`.

### Supported content

Use horizontal text with normal HTML space collapsing. Latin, Greek
and Cyrillic support word-based layout. For Chinese, Japanese and
Korean, ICU4X finds [Unicode line boundaries](https://www.unicode.org/reports/tr14/)
on the combined paragraph, including punctuation on either side of
a link. Permitted boundaries can receive extra spacing and break
without a hyphen. This is a horizontal Unicode baseline. Language-specific
publishing conventions and every CSS line-break mode are outside its scope.

The adapters also accept Armenian, Georgian, Devanagari, Bengali,
Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada, Malayalam and Sinhala.
ICU finds word boundaries in Thai, Lao, Khmer and Myanmar text. Those
boundaries permit breaks without adding inter-character spacing.
Single-direction text can mix scripts when the chosen fonts cover them.

For single-direction Arabic or Hebrew set `dir="rtl"` and
`lang` on the paragraph. The adapter uses word spacing and disables
tracking and automatic hyphenation. Mixed-direction paragraphs and
explicit directional controls use native wrapping. Script shaping
alone does not resolve bidirectional text.

The supported inline tags are `a`, `span`, `em`, `strong`, `b`,
`i`, `code`, `mark`, `small`, `abbr`, `time`, `cite`, `kbd`, `samp`, `var`,
`br` and `wbr`. React also accepts strings, numbers, arrays and fragments.
Use explicit nowrap scopes for phrases and U+00AD for discretionary
hyphens. Author styles should target semantic elements or classes.
Generic rules for every descendant span can affect the internal units.

Native wrapping handles opaque React components, editable text, controls,
media, unsupported scripts, mixed directions, vertical writing, generated
content, positioned or non-inline descendants and unsupported font settings.
Horizontal padding and borders work with sliced decoration and text at
both edges. Inline margins, cloned decoration and edge whitespace on a
decorated span select native wrapping. An indivisible word wider than
the measure also selects native wrapping.

## TeX reference

Use `profile: "tex"` to compare paragraph layout against LuaLaTeX. The
same option works on both HTML adapters, plain and styled layout functions
and the React APIs. The web profile remains the default. TeX mode uses
[TeX’s integer badness and demerits](https://raw.githubusercontent.com/TeX-Live/texlive-source/trunk/texk/web2c/tex.web),
fitness thresholds of 12 and 99, and TeX’s ordering of equally scored
paths. The solver accounts for a discretionary mark at the end of a line
and for lost kerning at the start of the continuation.

The comparison uses LuaHBTeX 1.24.0 from TeX Live 2026, fontspec and
HarfBuzz. The engine gets the same TTFs, axis coordinates and source text.
One CSS pixel is 72.27/96 TeX points. The template sets French spacing,
zero indent, no emergency stretch, pretolerance −1, tolerance 10,000,
line penalty 10, hyphen penalty 50, adjacent and double-hyphen demerits
10,000 and final-hyphen demerits 5,000. There is no expansion, protrusion
or tracking. These settings allow very loose lines in narrow columns,
including a single word. This is a controlled comparison with one
configuration of TeX. A document class, different language patterns or
the microtype package can change the result.

The generator reads LuaTeX’s line boxes after paragraph breaking. It checks
the emitted glyphs against the source and records each UTF-16 endpoint
and natural advance before justification. It never calls the local solver.
The six samples cover Source Sans 3, EB Garamond, Literata with optical
sizing, authored discretionaries, bold and DM Mono in one paragraph,
and automatic English hyphenation. Only the English sample uses automatic
patterns. The mixed sample uses a fixed, unbreakable code phrase.

| Check | What runs |
| --- | --- |
| `pnpm test:tex` | Test the built package against 90 recorded layouts at widths 240–520 px in 20 px steps. No TeX installation required. |
| `pnpm test:rich` | Check DOM offsets, painted geometry and teardown against those 90 layouts in Chromium, Firefox and WebKit. |
| `pnpm reference:tex --check` | With LuaLaTeX installed, independently regenerate and compare the recorded data. Omit `--check` to update the file. |
| `pnpm test:tex --sweep` | Run LuaLaTeX at all 266 intervening integer widths and compare 1,596 additional layouts without rewriting the file. Add `--details` for mismatches. |

On these six samples, `layoutRuns` matched all 9,924 internal breaks in
1,686 layouts. The largest absolute advance difference across 11,610
lines was 0.0004 CSS px to four decimal places. The test allows 0.01 px.
The single-font path matched the breaks for the 1,405 applicable layouts.
It shapes a literal hyphen with the whole painted line, whereas TeX can
insert a separately shaped mark. The largest difference there was 0.4417 px,
with a test limit of 0.5 px. These measurements compare advances. Actual
browser paint has a separate geometry check and can differ by device and
font rasterizer.

## Web comparison

`pnpm compare:justif` runs the Rich HTML example after `pnpm build:demo`.
For each width the same DOM Range reader measures both panes. It counts
chosen hyphens and checks whether the original link is still mounted.
It reports fallback widths separately. `--details` includes individual
widths. The test uses an unpadded code sample, 17 px Source Sans 3, DM Mono
and Justif 0.10.0. Both engines enhanced all 135 pairs across three
settings, 15 widths and Chromium, Firefox and WebKit.

| Median of the widest gaps before the final line | Local (CSS px) | Justif (CSS px) |
| --- | ---: | ---: |
| Matched space settings, manual breaks | 13.52 | 16.48–18.32 |
| Product features, manual breaks | 5.42–5.43 | 9.10–9.13 |
| Product features, English patterns | 4.72–4.84 | 5.37–5.92 |

Ranges span browser engines. Product mode sets local tracking up to
0.03 em, a final-line target of 33%, one-third shrink, optical margins and a pull of 0.7.
Justif uses its own product settings. With English enabled, the local
sample used 12 hyphen breaks and had two endings below 33% across the
15 widths in each browser. Justif used 23 and had four short endings.
This one sample cannot rank overall typography. Inspect the distribution
of spaces, tracking and chosen words together. The web lab also exposes
inline padding, borders and link identity. The separate
[typography lab](https://knuth-plass-wrap.current.space/#typography) lets you switch
between a supplied variable font and browser-selected fonts, toggle
optical margins and try five additional languages.

## What the optimizer minimizes

[Knuth and Plass](https://doi.org/10.1002/spe.4380111102) model paragraph
layout with boxes, flexible spaces and penalties. [Knuth's TeX source](https://cs.stanford.edu/~knuth/programs/tex.web)
explains why adjacent line fitness matters. Our fixed-measure solver
keeps the cheapest path for each fitness class at each break. Whether
the break adds a hyphen is already determined by that position. The
numeric API and high-level layout now share this implementation.

In the default web profile, badness grows with the cube of the adjustment ratio. Costs also account
for adjacent fitness changes, consecutive hyphens and leaving the last
word alone. A discarded space after a penalty has no width on the next
line. A discretionary hyphen contributes width only at its own break.
A final fill space cannot create an extra empty line. If the normal pass
fails, the engine retries with extra stretch and can report overfull lines.

The Rust test `optimal_paths_match_exhaustive_search` enumerates every
break subset for short synthetic paragraphs. It independently scores
paths from their items at 23 measures, 16 input variations and two
similarity settings. Every feasible case matched the minimum cost. This
validates the tested objective. Emergency breaks, browser font fallback
and nonlinear variable-font response are outside that guarantee.

## From glyph advances to CSS

The standard WASM build enables all eight of HarfRust's specialized
script shapers. Each shaping buffer gets one script. The engine splits
mixed text at script changes on grapheme boundaries, so a Latin prefix
does not disable Indic shaping. A change in break policy alone preserves
kerning and ligatures. The engine sets language and direction as described
in the [HarfBuzz manual](https://harfbuzz.github.io/setting-buffer-properties.html).
The original language tag stays available for shaping while dictionary
lookup can fall back from a regional tag to its primary language.
Registered rich runs let the shaper infer direction from the text.
The web profile measures in 1/64 of a font unit and converts the summed
advance to CSS pixels. Apple tracking uses 72 points per 96 CSS pixels.
Registered fonts include kerning with both neighbors of a retained space
in the same shaping style. For CSS stacks the browser measures each
space with its preceding text. The next span has independent word spacing
and can start a separate shaping run.
The TeX profile uses integer font units and independent interword glue
to match LuaHBTeX. The profile is part of the measurement cache key.
Incomplete shaping buffers are excluded from that cache.
[Unicode line breaking](https://www.unicode.org/reports/tr14/) guides
mandatory breaks, nonbreaking spaces and soft hyphens. Output ranges
partition the original JS string in UTF-16 code units. A generated
hyphen has no source character. The plain paragraph adapter uses those
ranges when copying a selection entirely inside a paragraph.

The HTML adapters read the computed `font-stretch` as the starting width.
For width-axis adjustment, set `hz` to an absolute range around this
coordinate (`fontStretch` in the plain API, default 100). A static font
has no axis adjustment. The solver estimates capacity at
the endpoints. It then shapes each chosen line as a whole at the final
axis setting, including kerning and any visible hyphen. It searches
toward the narrower endpoint if the available space shrink is insufficient.

[CSS Text](https://www.w3.org/TR/css-text-3/#word-spacing-property)
defines additional word spacing on separators, including nonbreaking
spaces. The engine limits compression to 20% of the ordinary space
advance and reports residual overflow. The renderer applies the resulting
`wordSpacing` value and lets CSS justify shorter lines. The browser
adapter observes the content box and schedules changes in an animation
frame to avoid [ResizeObserver delivery loops](https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver#observation_errors).
The plain-text adapter checks both painted edges of RTL lines because
overflow on the left can escape a scroll-width check. A discrepancy
over 0.5 CSS px returns the paragraph to native wrapping. Left-to-right
plain text needs no line probes. Rich paragraphs verify the painted
geometry after layout.

## Measurements

The plain-text website test used each case's recommended width and 237.5, 310, 363.75
and 501 CSS px. It exercised the real font files, regional English
hyphenation, width adjustment on supported fonts and live resizes.

| Browser engine | Lines checked | Worst right-edge overflow |
| --- | ---: | ---: |
| Chromium | 244 | 0.0157 px |
| Firefox | 244 | 0.1334 px |
| WebKit | 244 | 0.0077 px |

Values are rounded up. The browser test fails at 0.5 CSS px. It also
checks copying, native fallback, shared font lifetimes and restoration.
These results describe Playwright on macOS arm64. Native Safari, mobile
devices and arbitrary third-party fonts still need validation.

The separate engine check covered 14 TTF files, six paragraphs, seven
width settings, two hyphenation settings and two justification profiles.
With the longer link fixture, remeasuring complete lines found four
lines over by more than 0.1 px out of 20,324 across 2,352 layouts.
All four remaining cases had hyphenation off and a single indivisible
word wider than the measure. Both browser adapters use native text for
such paragraphs. These numbers are calculated advances, separate from
the browser observations above.

The Node 26 benchmark alternated byte input and a registered handle over
ten nearby widths with 20 warmups and 100 measurements per path. Median
engine times were about 1.07 ms versus 0.13 ms for Literata and 1.14 ms
versus 0.11 ms for Roboto Flex. Registration, downloading, DOM layout
and painting are excluded. Each registered font retains its shaping
data, up to eight variable instances, 16 plans and 4,096 measurements
in two batches. HarfRust matches plans using script, direction, language,
features and the applicable font variations. Measurements additionally
distinguish text, size, axes and profile. Runs longer than 512 UTF-8 bytes
bypass the measurement cache. Releasing the last handle drops these caches.
The WASM module keeps loaded dictionaries independently of font lifetime.

Run `pnpm test:harfbuzz` after `pnpm build:package` with `hb-shape` on
the path. This compares whole-run advances from the native HarfBuzz CLI
to the public plain and styled APIs. It uses four bundled fonts and
additional system faces when installed. With HarfBuzz 15.2.0 on macOS,
the largest difference across 14 fonts was 0.0131 CSS px. The samples
include Arabic joining, Devanagari conjuncts, decomposed Hangul, kerning
across spaces and Apple tracking. Matching an advance does not establish
glyph-by-glyph equivalence or native browser paint.

## Limits and verification

The rich regression suite exercises a variable body font and a static
monospace face in Chromium, Firefox and WebKit. It checks a single
multiline link through SSR, hydration, width changes, fallback and recovery.
It covers listener and ref identity, focus, selection, a simulated copy
event in both clipboard formats, source edits and forced geometry mismatches.
Additional cases check optical margins, the Roboto Flex width axis, a
failed registered family, CSS fallback stacks, Japanese, Chinese, Korean,
Arabic and Hebrew across four widths, both with and without optical
margins. A local check of the typography lab exercised seven specimens
at four widths each in Chromium, Firefox, WebKit and native Safari 27.4.
All 112 combinations returned enhanced layouts on the test Mac. Results
for CSS stacks depend on the installed fonts. The browser search API
is exercised where available. Native browser UI,
screen readers and physical mobile devices require separate manual checks.

```sh
pnpm build:package
pnpm test:metrics
pnpm exec playwright install chromium firefox webkit
pnpm test:consumer
pnpm test:rich
pnpm test:browser --all
```
