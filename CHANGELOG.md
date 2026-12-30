# Changelog

## 2.2.0

- Update the local HarfRust fork to 0.16.2 (HarfBuzz 15.2.0). Retain optional script shapers, Apple font tables, shared font caches and variable axes.
- Enable all standard script shapers in the web build. Measure fractional advances, size-dependent Apple tracking and kerning on either side of spaces. The TeX profile keeps integer font units and independent spaces.
- Shape mixed scripts at grapheme boundaries. Support more Indic scripts and single-direction Arabic and Hebrew in HTML. Find word breaks in Thai, Lao, Khmer and Myanmar text.
- Honor the starting font stretch in plain layout, React and HTML. Keep kerning and ligatures across inline changes to break policy.
- Preserve ligatures across unused soft hyphens. Use each dictionary’s minimum break distances for short and punctuated words.
- Update the runtime-loaded Hypher fork to 0.1.8 and improve Finnish hyphenation. The other 16 dictionaries are unchanged.
- Share font downloads, WOFF2 decoding and registered handles across active views. Reuse HarfRust plans and variable instances across resizes and keep measurements for multiple languages and directions.
- Load dictionaries on demand, validate incoming files, preserve explicit installations and let failed downloads retry. Repeated Node initialization reuses loaded assets.
- Update mounted layouts when a dictionary changes. Match decomposed accents and Norwegian language aliases. Hyphenate whole words across compatible inline elements while preserving source offsets.
- Ship third-party and dictionary notices with the library and demo. Update EB Garamond and Roboto Flex and include credits for every bundled font.

The npm package includes the [MIT license](https://github.com/currentspace/knuth-plass-wrap/blob/v2.2.0/LICENSE), [third-party licenses and dictionary credits](https://github.com/currentspace/knuth-plass-wrap/blob/v2.2.0/public/THIRD_PARTY_NOTICES.txt) and the WOFF2 decoder license. Keep the notices in `dist/wasm/` with redistributed assets. The demo also includes [font credits and licenses](https://github.com/currentspace/knuth-plass-wrap/blob/v2.2.0/fonts/OFL.txt) and the [Justif license](https://knuth-plass-wrap.current.space/justif-LICENSE.txt).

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
- Update the vendored HarfRust fork to upstream HarfRust 0.6.0 / HarfBuzz 14.1.0.
- Ship all 17 hyphenation trie files in the npm package and validate them during release.
