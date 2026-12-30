// Keep prebuilt WASM and demo builds usable without Rust or a network connection.
// Run after building WASM so Cargo's target-specific source files are available.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const read = (file) => readFileSync(file, "utf8");
const { packages } = JSON.parse(execFileSync("cargo", [
  "metadata", "--locked", "--offline", "--format-version", "1",
  "--manifest-path", "wasm/Cargo.toml", "--filter-platform", "wasm32-unknown-unknown",
], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }));
const groups = new Map();
function include(name, file) {
  const body = read(file).replaceAll("\r\n", "\n").trimEnd();
  if (!body) throw new Error("Empty notice in " + file);
  if (!groups.has(body)) groups.set(body, []);
  groups.get(body).push(name);
}

const harfrust = packages.find((pkg) => pkg.name === "harfrust-lite");
const hypher = packages.find((pkg) => pkg.name === "hypher-dynamic");
const decoder = fileURLToPath(import.meta.resolve("woff2-encoder/package.json"));
const sections = [
  "knuth-plass-wrap — third-party software and data",
  "HarfRust " + harfrust.version + " (https://github.com/harfbuzz/harfrust)\n" +
    "HarfBuzz developers and RustyBuzz contributors. Modified to make script shapers and AAT optional.",
  "Hypher " + hypher.version + " (https://github.com/typst/hypher)\n" +
    "Laurenz Mädje and contributors. Modified to load hyphenation tries at runtime.",
  "The 17 dictionaries are unmodified Hypher tries. The complete upstream NOTICE follows the software licenses. " +
    "It also lists languages omitted from this distribution.",
];
include("HarfRust", "crates/harfrust-lite/LICENSE");
include("HarfRust Unicode data", "crates/harfrust-lite/LICENSE-UNICODE");
include("Hypher (MIT option)", "crates/hypher-dynamic/LICENSE-MIT");
include("woff2-encoder " + JSON.parse(read(decoder)).version, join(dirname(decoder), "LICENSE"));
include("Google WOFF2 (https://github.com/google/woff2)", "docs/licenses/woff2.txt");
include("Brotli (https://github.com/google/brotli)", "docs/licenses/brotli.txt");

// Include the locked Rust graph, including build-time code. Select the MIT
// option where available and preserve additional Unicode and copyright files.
for (const pkg of packages.filter((p) => p.source).sort((a, b) => a.name < b.name ? -1 : 1)) {
  const dir = dirname(pkg.manifest_path);
  const name = pkg.name + " " + pkg.version;
  const main = ["LICENSE-MIT", "LICENSE", "LICENSE.txt"].find((file) => existsSync(join(dir, file)));
  if (!main) throw new Error("Review the license for " + name);
  include(name, join(dir, main));
  for (const file of ["LICENSE-UNICODE", "COPYRIGHT", "NOTICE"]) {
    if (existsSync(join(dir, file))) include(name, join(dir, file));
  }
}
for (const [body, names] of groups) sections.push(names.join(", ") + "\n\n" + body);
sections.push("Hypher pattern notices\n\n" + read("crates/hypher-dynamic/NOTICE"));
const output = sections.join("\n\n");
const file = "public/THIRD_PARTY_NOTICES.txt";
if (process.argv.includes("--check")) {
  if (read(file) !== output) throw new Error("Run node scripts/generate-notices.mjs after dependency changes");
} else {
  writeFileSync(file, output);
}
