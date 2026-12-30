# Dependency and layout review

29 December 2026

This review records the dependency upgrade baseline. The subsequent
[browser rendering work](BROWSER_RENDERING.md) implements and measures
the spacing, caching, source-range and language improvements below.

## What the upgrade changed

The project now uses pnpm 12.31, React 19.3, Vite 8.4, ESLint 10 and
Playwright 1.66. The demo pins Justif 0.10.0 from npm. The library ships the
decoder from `woff2-encoder` 2.0.0 as a lazy module. The previous decoder
returned a view into a 16 MiB heap in Node and never finished initializing
in the bundled browser test. The new test compares a WOFF2 URL, raw TTF
bytes and a weight map against the same expected lines.

The Rust build uses ICU4X segmenter 2.4, wasm-bindgen 0.2.131 and
read-fonts 0.47. The local HarfRust fork still controls which shapers ship.
It handles the new lookup list offsets but still skips unsupported
extended-glyph subtables. Retain smallvec 1.x and core_maths 0.1.x while
the fork targets Rust 1.85. Use stable Rust for the full WASM build.

TypeScript 6.0.3 satisfies the installed typescript-eslint 8.79 peer range
(`>=4.8.4 <6.1.0`). TypeScript 7.1.2 passed a separate source check and
strict NodeNext checks against a clean npm install, with and without React.
Move the development compiler to 7 when the lint parser supports it.

## Upgrade checks

The final npm tarball installed with no required runtime dependencies and
included all 17 dictionaries. I loaded the standalone ESM and UMD builds
from that install in Chromium, Firefox and WebKit. Both formats decoded
the same independently compressed font and produced the same five
English lines in all three engines. Native Safari was outside this run.

I compared the checked-in WASM binary against the rebuilt module on macOS
arm64. All **2,352 layout results** matched, including serialized widths
and line text. The matrix covered 14 TTF files, six demo paragraphs, seven
width settings, English hyphenation on and off, and two profiles. One
profile disabled similarity and width changes. The other used 2,000
similarity demerits and a 98–102 width range. All **924 word widths**
matched across 11 strings, two weights and three width-axis values.
This checks the supplied fonts and samples. It leaves complex-script
coverage and untested font formats open.

| WASM size in bytes | Previous | Updated |
| --- | ---: | ---: |
| Raw | 861,770 | 859,836 |
| Node `gzipSync` | 522,625 | 526,313 |

## 1. Make the renderer honor the spacing chosen by the engine

[The Rust engine](../wasm/src/lib.rs) allows each ordinary space to
shrink by 20%. [The component](../src/react/KnuthPlassWrap.tsx) and
[the demo](../src/demo/App.tsx) rely on CSS justification, which left
spaces at their natural width on overfull lines. Both WASM builds
measured the same problematic lines. For example, the 360 px punctuation
line measured 364.173 px both as a whole and as the sum of its parts.
Its six spaces provide 4.56 px of allowed shrinkage.

I tested the controlled demo fixtures with a temporary CSS
`word-spacing` value computed from the target width and WASM advances.
For a non-final line with ordinary spaces, the trial used
`min(0, (targetWidth - boxW) / spaceCount - spaceWidth)`. Browser
`Range` measurements served only to check the result.

| Worst right-edge overflow in CSS px | Chromium 161 | Firefox 162 | WebKit 27.2 |
| --- | ---: | ---: | ---: |
| Editorial | 3.453 → 0.000 | 3.483 → 0.017 | 3.439 → 0.000 |
| Punctuation | 4.188 → 0.000 | 4.183 → 0.000 | 4.173 → 0.000 |
| Width axis | 1.031 → 0.047 | 1.033 → 0.033 | 1.026 → 0.038 |

The other three fixtures had zero overflow before and after. The trial
did not change shipped rendering. Have Rust report eligible gaps and
bounded adjustments after the final width-axis pass. Apply those values
declaratively in both renderers. Cover final lines, nonbreaking spaces,
no-space scripts, long unbreakable tokens and mixed styles before
tightening [the 6 px test](../tests/e2e/overflow.spec.ts) to a subpixel
limit for ordinary prose. Keep true emergency breaks explicit.

## 2. Reuse font handles during resizing and bound memory

In a Node 26 benchmark, I alternated the two APIs over ten adjacent
widths, with 20 warmups and 100 timed layouts per API. These are local
medians for the engine call alone. The registered path started with a
warm cache and excluded registration cost.

| Demo input | Passing bytes each time | Reusing a handle |
| --- | ---: | ---: |
| Literata editorial | 1.70 ms | 0.15 ms |
| Roboto Flex with width adjustment | 3.81 ms | 0.18 ms |

The React component and hook pass bytes on each layout. A registered
font retains its bytes and cached word advances. `layout_paragraph_impl`
still constructs `FontRef` and `ShaperData` each time. First share a
registered handle for the lifetime of a loaded font and unregister on
release. Bound both `RegisteredFont.shape_cache` and the demo's
`localLayoutCache`, which retains full text and width combinations.
Measure memory after editing thousands of distinct paragraphs and
unmounting the last consumer. Compare cold layout and resize latency
separately before adding more persistent shaping state.

## 3. Preserve source text before adding rich content

With DM Mono at 16 px and a 140 px measure, `First\nSecond  third`
became the lines `First Second` and `third`. The output loses both the
authored newline and the repeated space. Add UTF-16 source ranges, run
IDs and explicit break kinds to the WASM result first. Mark inserted
hyphens separately. A useful first integration test spans one link
over several lines, resizes it, and verifies a single tab stop, retained
focus and exact copied source text. Fall back to native rendering for
unsupported constructs.

## 4. Separate dictionary lookup from shaping language

With only the English dictionary loaded, the same DM Mono paragraph
split `accomplishments` at `accomplish-` with `en` and left it whole with
`en-US`. Resolve exact dictionary keys first, then try a supported
primary language. Keep the original tag for shaping. Currently
`shape_cache_key` includes language and direction while
`shape_word_advance_uncached` guesses buffer properties. The layout
code ignores writing mode and sums horizontal advances. Add fixtures
for regional tags and mixed direction, and route unsupported script or
vertical layouts to a native fallback until verified.

## Rechecking the package

Run `pnpm test:all` for Rust, TypeScript, SSR, built exports, the React
consumer and the development demo. The preset diagnostic flags overflow
above 2 px without failing the suite. Run `pnpm build:demo` followed by
`KP_TEST_PREVIEW=1 pnpm test:e2e:pw` to exercise the production demo.
Rebuild with `pnpm build:package` before packing the library because the
two builds replace the same directory.
