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
[the rich comparison](http://127.0.0.1:5173/?case=inline#live-lab) with
`pnpm dev` running. Try changing the width and selecting part of the link.

### How layout works

1. Partition each text leaf into stable inline spans. A word and its
   trailing source whitespace normally share a span. React renders these
   spans on both the server and client. Existing HTML keeps its authored
   elements while the controller splits text nodes.
2. Read computed typography from the authored parents and match registered
   font files. Load the selected faces and share their WASM handles.
3. Call `layoutRuns` once with the styled text and explicit breaks. The
   engine shapes adjacent pieces of a word together when their shaping
   settings match. It uses the same active-node search as plain text.
   The final ordinary space gets a widow penalty. A chosen space disappears
   from the line width. A chosen discretionary hyphen contributes its mark.
   Each retained gap stretches or shrinks in proportion to the advance of
   its own font. Compression stops at 20%.
4. Update span styles in place. Selected source spaces can wrap, and
   unselected spaces use `white-space: nowrap`. The browser fragments the
   original link. No algorithmic line break adds a text character or a
   `<br>`. The renderer reserves up to 1/60 CSS px per adjusted space,
   capped at 0.25 px per line, to absorb fractional advance rounding.
   It preserves the compression floor and the solver's chosen breaks.
5. Check the painted rectangles of every visible unit with a DOM Range.
   The line must occupy one row, advance below the previous row and match
   its predicted width within 1 CSS px. On mismatch, clear layout styles
   for the whole paragraph. Browser measurements never adjust the solver
   or trigger a spacing correction pass.

Copying within one paragraph removes internal wrappers from the clipboard
HTML and retains the selected original text. An authored `<br>` contributes
a newline. The browser handles selections across paragraph boundaries.
The controller reacts to width changes and font loading. Call
`await controller.refresh()` after changing CSS without resizing. Call
`controller.destroy()` when removing the view. React manages cleanup itself.

### Supported content

Use horizontal LTR Latin, Greek or Cyrillic text with normal HTML space
collapsing. The supported inline tags are `a`, `span`, `em`, `strong`, `b`,
`i`, `code`, `mark`, `small`, `abbr`, `time`, `cite`, `kbd`, `samp`, `var`,
`br` and `wbr`. React also accepts strings, numbers, arrays and fragments.
Use explicit nowrap scopes for phrases and U+00AD for discretionary
hyphens. Author styles should target semantic elements or classes.
Generic rules for every descendant span can affect the internal units.

Native wrapping handles opaque React components, editable text, controls,
media, unsupported scripts, mixed directions, vertical writing, generated
content, positioned or non-inline descendants, inline box edges and
unsupported font settings. A missing face or glyph and an indivisible word
wider than the measure also select native wrapping. Rich layout currently
uses explicit break hints and HTML spaces. The plain renderer additionally
supports automatic hyphenation, UAX #14 and per-line width-axis adjustment.

## What the optimizer minimizes

[Knuth and Plass](https://doi.org/10.1002/spe.4380111102) model paragraph
layout with boxes, flexible spaces and penalties. [Knuth's TeX source](https://cs.stanford.edu/~knuth/programs/tex.web)
explains why adjacent line fitness matters. Our fixed-measure solver
keeps the cheapest path for each fitness class at each break. Whether
the break adds a hyphen is already determined by that position. The
numeric API and high-level layout now share this implementation.

Badness grows with the cube of the adjustment ratio. Costs also account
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

The engine sets language and direction on the shaping buffer, as described
in the [HarfBuzz manual](https://harfbuzz.github.io/setting-buffer-properties.html).
The original language tag stays available for shaping while dictionary
lookup can fall back from a regional tag to its primary language.
[Unicode line breaking](https://www.unicode.org/reports/tr14/) guides
mandatory breaks, nonbreaking spaces and soft hyphens. Output ranges
partition the original JS string in UTF-16 code units. A generated
hyphen has no source character. The plain paragraph adapter uses those
ranges when copying a selection entirely inside a paragraph.

For optional width-axis adjustment, set `hz` to a range surrounding
100 that the supplied font supports. The solver estimates capacity at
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
The plain-text adapter leaves rendered-line measurements to the tests.
Rich paragraphs verify the painted geometry after layout.

## Measurements

The six controlled demo cases previously had up to 4.188 CSS px of
right-edge overflow. The maximum after the change was 0.047 px. A separate
plain-text website test used each case's recommended width and 237.5, 310, 363.75
and 501 CSS px. It exercised the real font files, regional English
hyphenation, width adjustment on supported fonts and live resizes.

| Browser engine | Lines checked | Worst right-edge overflow |
| --- | ---: | ---: |
| Chromium 161 | 244 | 0.0782 px |
| Firefox 162 | 244 | 0.0834 px |
| WebKit 27.2 | 244 | 0.0521 px |

Values are rounded up. The browser test fails at 0.5 CSS px. It also
checks copying, native fallback, shared font lifetimes and restoration.
These results describe Playwright on macOS arm64. Native Safari, mobile
devices and arbitrary third-party fonts still need validation.

The separate engine check covered 14 TTF files, six paragraphs, seven
width settings, two hyphenation settings and two justification profiles.
With the longer link fixture, remeasuring complete lines found four
lines over by more than 0.1 px out of 20,409 across 2,352 layouts.
All four remaining cases had hyphenation off and a single indivisible
word wider than the measure. Both browser adapters use native text for
such paragraphs. These numbers are calculated advances, separate from
the browser observations above.

The Node 26 benchmark alternated byte input and a registered handle over
ten nearby widths with 20 warmups and 100 measurements per path. Median
engine times were about 2.1 ms versus 0.1 ms for Literata and 4.2 ms
versus 0.09 ms for Roboto Flex. Registration, downloading, DOM layout
and painting are excluded. Each registered font retains its shaping
data and at most 4,096 cached measurements. Runs longer than 512 UTF-8
bytes bypass the cache.

## Limits and verification

The rich regression suite exercises a variable body font and a static
monospace face in Chromium, Firefox and WebKit. It checks a single
multiline link through SSR, hydration, width changes, fallback and recovery.
It covers listener and ref identity, focus, selection, a simulated copy
event in both clipboard formats, source edits and forced geometry mismatches.
The browser search API is exercised where available. Native browser UI,
screen readers and physical mobile devices require separate manual checks.

```sh
pnpm build:package
pnpm test:metrics
pnpm exec playwright install chromium firefox webkit
pnpm test:consumer
pnpm test:rich
pnpm test:browser --all
```
