# harfrust-lite

This is the text shaper for knuth-plass-wrap, derived from
[HarfRust 0.16.2](https://github.com/harfbuzz/harfrust/tree/bc38b4e8f1e42a67b063e23151346edcabdb0a91/harfrust).
HarfRust is a Rust port of HarfBuzz descended from RustyBuzz. This release
tracks HarfBuzz 15.2.0. See the [MIT license](LICENSE), the
[Unicode data license](LICENSE-UNICODE) and the [upstream changelog](CHANGELOG.md).

The starting point is the published `harfrust-0.16.2.crate` with SHA-256
`d29463af2039b1bd7ccf60cb9f11fafbfe14b18ab6fb1790dab57aba456e155f`.
The local manifest omits workspace tools and enables shapers individually.
The web build enables all eight standard script shapers, Apple table
support and legacy kerning. The WASM crate's `script-shapers` feature
selects this crate's defaults. To check a custom reduced build, run
`cargo check --manifest-path wasm/Cargo.toml --target wasm32-unknown-unknown --no-default-features`
from the project root. A disabled script uses the generic OpenType shaper,
which can return an incorrect width even if all glyphs are present.

- Khmer and Myanmar use Indic modules. USE requires Arabic joining.
  Indic version 3 tags select USE when present. A disabled shaper falls
  back to the generic shaper.
- The generic shaper has a stable address because the AAT planner uses
  pointer identity to detect it.
- Upstream's optional `wasm` feature is for executing a font's own shaping
  module. The web build leaves it disabled.

## Tests

Run `pnpm test:harfrust` from the project root. The local tests reuse the
repository's Roboto for tests that just need a font. Some tests need
specific upstream fixtures omitted from the published crate. To run these
too, extract the pinned upstream source archive outside this repository.
From the project root, set `upstream` to that extracted source root and run

```sh
work=$(mktemp -d)
mkdir -p "$work/crates/harfrust-lite"
cp -R crates/harfrust-lite/Cargo.toml crates/harfrust-lite/src "$work/crates/harfrust-lite/"
ln -s "$PWD/fonts" "$work/fonts"
ln -s "$upstream/harfrust/tests" "$work/crates/harfrust-lite/tests"
ln -s "$upstream/harfrust/benches" "$work/crates/harfrust-lite/benches"
ln -s "$upstream/fuzz" "$work/crates/fuzz"
HARFRUST_BUDGET_FONTS="$PWD/fonts" RUSTFLAGS="--cfg harfrust_fixtures" \
  cargo test --manifest-path "$work/crates/harfrust-lite/Cargo.toml" --all-features --lib -- --include-ignored
```

The upstream fixture files stay out of both distributions.
