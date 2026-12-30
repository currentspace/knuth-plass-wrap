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
Only the tests measure rendered lines with DOM ranges.

## Measurements

The six controlled demo cases previously had up to 4.188 CSS px of
right-edge overflow. The maximum after the change was 0.047 px. A separate
website test used each case's recommended width and 237.5, 310, 363.75
and 501 CSS px. It exercised the real font files, regional English
hyphenation, width adjustment on supported fonts and live resizes.

| Browser engine | Lines checked | Worst right-edge overflow |
| --- | ---: | ---: |
| Chromium 161 | 237 | 0.0782 px |
| Firefox 162 | 237 | 0.0834 px |
| WebKit 27.2 | 237 | 0.0521 px |

Values are rounded up. The browser test fails at 0.5 CSS px. It also
checks copying, native fallback, shared font lifetimes and restoration.
These results describe Playwright on macOS arm64. Native Safari, mobile
devices and arbitrary third-party fonts still need validation.

The separate engine check covered 14 TTF files, six paragraphs, seven
width settings, two hyphenation settings and two justification profiles.
Remeasuring complete lines gave 1,499 lines over by more than 0.1 px
out of 19,578 before the rendering work and 4 out of 19,764 afterward.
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

The automatic website adapter targets plain left-to-right Latin, Greek
and Cyrillic paragraphs with regular styles. It leaves elements with
links, emphasis, editing controls, vertical writing, unsupported scripts
or unavailable glyphs in native layout. The headless API uses horizontal
advances. Full bidirectional itemization, multi-font runs, shaping across
semantic inline boundaries, floats and optical margin alignment remain
future work. A useful next test is one keyboard-focusable link that
spans multiple lines and retains focus through reflow.

```sh
pnpm build:package
pnpm test:metrics
pnpm exec playwright install chromium firefox webkit
pnpm test:consumer
pnpm test:browser --all
```
