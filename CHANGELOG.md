# Changelog

## Unreleased

- Add `layoutRuns` for styled text with multiple registered fonts, UTF-16 ranges and per-gap spacing.
- Add `enhanceRichParagraph` and React 19 `KnuthPlassParagraph` with stable inline elements, hydration, layout verification and native fallback.
- Keep source text or the supplied fallback visible when plain React layout cannot load a font, WASM or dictionary.
- Add a live rich HTML example and test reflow, focus, selection and copying in Chromium, Firefox and WebKit.

## 2.0.0

- Move the package to core-first npm exports with React 19 as an optional peer entry point.
- Add Unicode-aware line breaking with ICU4X/UAX #14 and language metadata for shaping and hyphenation.
- Add reusable WASM font handles and a shaping cache for repeated layout work.
- Return exact line `text` and layout `segments` while keeping compatibility fields.
- Update the vendored HarfRust fork to upstream HarfRust 0.6.0 / HarfBuzz 13.0.0.
- Ship all 17 hyphenation trie files in the npm package and validate them during release.
