import { defineConfig, type Plugin, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFileSync, mkdirSync } from "node:fs";
import { HYPHENATION_LANGS } from "./src/core/dictionaries.js";

function copyWasmPlugin(): Plugin {
  return {
    name: "copy-wasm-assets",
    closeBundle() {
      const distWasm = resolve(import.meta.dirname, "dist/wasm");
      mkdirSync(distWasm, { recursive: true });
      copyFileSync(
        resolve(import.meta.dirname, "public/THIRD_PARTY_NOTICES.txt"),
        resolve(distWasm, "THIRD_PARTY_NOTICES.txt"),
      );
      // Keep the decoder lazy even for standalone ESM and UMD consumers.
      const decoder = fileURLToPath(import.meta.resolve("woff2-encoder/decompress"));
      copyFileSync(decoder, resolve(distWasm, "woff2-decompress.js"));
      const packageDir = dirname(fileURLToPath(import.meta.resolve("woff2-encoder/package.json")));
      copyFileSync(resolve(packageDir, "LICENSE"), resolve(distWasm, "woff2-LICENSE.txt"));
      copyFileSync(
        resolve(import.meta.dirname, "wasm/pkg/kp_break_wasm.js"),
        resolve(distWasm, "kp_break_wasm.js"),
      );
      copyFileSync(
        resolve(import.meta.dirname, "wasm/pkg/kp_break_wasm_bg.wasm"),
        resolve(distWasm, "kp_break_wasm_bg.wasm"),
      );
      copyFileSync(
        resolve(import.meta.dirname, "wasm/pkg/kp_break_wasm.d.ts"),
        resolve(distWasm, "kp_break_wasm.d.ts"),
      );

      // Copy hyphenation trie binaries
      const hyphenDir = resolve(distWasm, "hyphenation");
      mkdirSync(hyphenDir, { recursive: true });
      for (const lang of HYPHENATION_LANGS) {
        copyFileSync(
          resolve(import.meta.dirname, `crates/hypher-dynamic/tries/${lang}.bin`),
          resolve(hyphenDir, `${lang}.bin`),
        );
      }
    },
  };
}

function rewriteWasmImportPlugin(): Plugin {
  return {
    name: "rewrite-wasm-import",
    renderChunk(code) {
      return code
        .replace(/["']woff2-encoder\/decompress["']/g, '"./wasm/woff2-decompress.js"')
        .replace(
          /["'][./]*wasm\/pkg\/kp_break_wasm\.js["']/g,
          '"./wasm/kp_break_wasm.js"',
        )
        // Only skip URL expansion in this library build. The consumer must
        // see the URL template to include the .bin files in its own build.
        .replace(/(?:\/\* @vite-ignore \*\/\s*)?`\.\.\/\.\.\/crates\/hypher-dynamic\/tries\//g, "`./wasm/hyphenation/");
    },
  };
}

export default defineConfig(({ mode }): UserConfig => {
  if (mode === "demo") {
    return {
      plugins: [react(), {
        name: "bundle-demo-dictionaries",
        enforce: "pre",
        transform(code, id) {
          if (id.endsWith("/core/hyphenation.ts")) return code.replace("/* @vite-ignore */", "");
        },
      }],
      build: {
        outDir: "dist/client",
        // Keep small dictionaries such as Finnish out of the initial JS too.
        assetsInlineLimit: (file) => file.endsWith(".bin") ? false : undefined,
      },
    };
  }

  if (mode === "umd") {
    return {
      plugins: [rewriteWasmImportPlugin()],
      define: { "import.meta.url": "__kpScriptUrl" },
      publicDir: false,
      build: {
        lib: {
          entry: resolve(import.meta.dirname, "src/core/index.ts"),
          name: "KnuthPlassWrap",
          formats: ["umd"],
          fileName: () => "knuth-plass-wrap.umd.js",
        },
        outDir: "dist",
        emptyOutDir: false,
        rolldownOptions: {
          external: [/wasm\/pkg\/kp_break_wasm/, "woff2-encoder/decompress"],
          output: {
            // Capture the script location before any asynchronous font or trie loads.
            intro: "const __kpScriptUrl = typeof document === 'undefined' ? globalThis.location?.href : document.currentScript?.src || document.baseURI;",
            globals: {
              "./wasm/kp_break_wasm.js": "KPBreakWasm",
            },
          },
        },
      },
    };
  }

  return {
    plugins: [react(), copyWasmPlugin(), rewriteWasmImportPlugin()],
    publicDir: mode === "development" ? "public" : false,
    build: {
      lib: {
        entry: {
          index: resolve(import.meta.dirname, "src/pkg-index.ts"),
          core: resolve(import.meta.dirname, "src/core/index.ts"),
          "core-node": resolve(import.meta.dirname, "src/core/wasm-node.ts"),
          react: resolve(import.meta.dirname, "src/react/index.ts"),
        },
        formats: ["es", "cjs"],
      },
      rolldownOptions: {
        // Resolve import.meta.url against the emitted file in CommonJS.
        platform: "node",
        external: [
          "react",
          "react-dom",
          "react/jsx-runtime",
          "woff2-encoder/decompress",
          /^node:/,
          /wasm\/pkg\/kp_break_wasm/,
        ],
      },
    },
  };
});
