# hypher-dynamic

Derived from [Hypher 0.1.8](https://github.com/typst/hypher/tree/d81cc506416bffef2a75ee2dc969d4b41bc36613)
by Laurenz Mädje and contributors. The upstream source is available under
[MIT](LICENSE-MIT) or [Apache 2.0](LICENSE-APACHE). This distribution uses
the MIT option for the code. Each dictionary has its own terms.

The fork takes trie bytes and left and right bounds at runtime. This keeps
the dictionaries out of the WASM binary and lets callers load languages
independently. The fork adds `valid_trie` to check reachable nodes and
their byte ranges before WASM installs a dictionary. It also checks
that split offsets fall on UTF-8 character boundaries. The 17 files in `tries/` are unmodified copies from
`hypher-0.1.8.crate` with archive SHA-256
`45f2b4f6b5da34d400d4c112eadcc14512cc5d04307a8eee182586d9bebd7ce6`.
The [source patterns](https://github.com/typst/hypher/tree/d81cc506416bffef2a75ee2dc969d4b41bc36613/patterns)
include the Finnish school patterns used since this update.

[NOTICE](NOTICE) is the complete, verbatim [upstream pattern notice](https://github.com/typst/hypher/blob/181f0a97bdb938b42f5557cf48cd57a38d24ae77/NOTICE).
It postdates the release. All 17 packaged tries match the files at that
revision byte for byte. The notice also describes patterns outside this subset.

Run `pnpm test:hypher` from the project root. When updating, compare the
bounds in upstream `src/lang.rs`, check each binary against the chosen
release, and regenerate the bundled notices with
`node scripts/generate-notices.mjs`.
