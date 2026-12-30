# Changelog

## 2.1.0

- Enhance existing text with `enhanceParagraph` and rich HTML with `enhanceRichParagraph`. Links, focus, selection and event listeners survive reflow.
- Render semantic rich text with React 19 `KnuthPlassParagraph`, including server rendering, hydration and native fallback.
- Use `layoutRuns` for styled text with multiple fonts, UTF-16 source ranges, chosen breaks and per-fragment adjustments.
- Choose the optional TeX profile for plain text and styled runs. The reference suite compares line breaks and natural advances with LuaLaTeX.
- Measure browser font stacks directly or register fonts for repeatable shaping and variable-width fitting. Enable optical margins, bounded tracking and a final-line target independently.
- Support language-aware hyphenation, inline padding and borders, Unicode breaks for Chinese, Japanese and Korean, and browser-shaped single-direction Arabic and Hebrew.
- Explore the [LuaLaTeX reference](https://knuth-plass-wrap.current.space/#tex), [Justif comparison](https://knuth-plass-wrap.current.space/?case=inline#live-lab) and [typography lab](https://knuth-plass-wrap.current.space/#typography).

The web profile remains the default. TypeScript users constructing their own `Line` objects should supply the new width, source range, break and diagnostic fields. See the [browser rendering guide](https://github.com/currentspace/knuth-plass-wrap/blob/v2.1.0/docs/BROWSER_RENDERING.md).

## 2.0.0

- Move the package to core-first npm exports with React 19 as an optional peer entry point.
- Add Unicode-aware line breaking with ICU4X/UAX #14 and language metadata for shaping and hyphenation.
- Add reusable WASM font handles and a shaping cache for repeated layout work.
- Return exact line `text` and layout `segments` while keeping compatibility fields.
- Update the vendored HarfRust fork to upstream HarfRust 0.6.0 / HarfBuzz 13.0.0.
- Ship all 17 hyphenation trie files in the npm package and validate them during release.
