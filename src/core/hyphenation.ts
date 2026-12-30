import { HYPHENATION_LANGS } from "./dictionaries.js";
import type { BinaryData } from "./types.js";

let _loadFn: ((lang: string, data: Uint8Array) => void) | null = null;
let _hasFn: ((lang: string) => boolean) | null = null;

// Only revisions live in JS. WASM owns and validates the dictionary bytes.
const versions = new Map<string, number>();
let revision = 0;
const listeners = new Set<() => void>();
const normalize = (tag: string) => tag.toLowerCase().replace(/_/gu, "-");
const bundledKey = (primary: string) => primary === "nb" || primary === "nn" ? "no" : primary;

export function dictionaryVersion(tag: string): number {
  const normalized = normalize(tag);
  const primary = normalized.split("-", 1)[0];
  return versions.get(normalized) ?? versions.get(primary) ?? versions.get(bundledKey(primary)) ?? 0;
}

export function subscribeDictionaries(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function toUint8Array(data: BinaryData): Uint8Array {
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(data);
}

/** @internal Wire up the WASM bindings after init(). */
export function _setHyphenationBindings(
  load: (lang: string, data: Uint8Array) => void,
  has: (lang: string) => boolean,
): void {
  _loadFn = load;
  _hasFn = has;
}

/**
 * Load hyphenation trie data for a language into the WASM module.
 *
 * Must be called after {@link init}. Typically you'll use
 * {@link loadHyphenationLangs} instead, which handles fetching.
 *
 * @param lang - Language tag (e.g. `"en"`, `"en-GB"`, `"de"`)
 * @param data - The raw trie binary (contents of `<lang>.bin`)
 */
export function loadHyphenationData(lang: string, data: BinaryData): void {
  if (!_loadFn) {
    throw new Error(
      "knuth-plass-wrap: WASM not initialized. Call init() first.",
    );
  }
  _loadFn(lang, toUint8Array(data));
  versions.set(normalize(lang), ++revision);
  for (const listener of listeners) listener();
}

/**
 * Check the exact installed dictionary key, ignoring case and separator.
 *
 * @param lang - ISO 639-1 language code
 */
export function hasHyphenationData(lang: string): boolean {
  if (!_hasFn) return false;
  return _hasFn(lang);
}

const pending = new Map<string, { url: string; ready: Promise<void> }>();

/** An exact installation always wins. Only bundled files use primary tags. */
export function dictionaryFile(tag: string, custom: boolean, optional = false): string | undefined {
  if (hasHyphenationData(tag)) return;
  let lang = custom ? tag : tag.split(/[-_]/, 1)[0].toLowerCase();
  if (lang !== tag && hasHyphenationData(lang)) return;
  if (!custom && lang !== bundledKey(lang)) {
    lang = bundledKey(lang);
    if (hasHyphenationData(lang)) return;
  }
  if (!custom && !HYPHENATION_LANGS.includes(lang)) {
    if (optional) return;
    throw new Error(`No bundled hyphenation data for "${tag}"`);
  }
  if (!/^[a-zA-Z0-9]+(?:[-_][a-zA-Z0-9]+)*$/u.test(lang)) {
    throw new Error(`Invalid dictionary language "${tag}"`);
  }
  return lang;
}

/** Automatic adapters can still shape languages without bundled patterns. */
export function missingDictionary(tag: string): string | undefined {
  return dictionaryFile(tag, false, true);
}

async function install(lang: string, url: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch hyphenation data for "${lang}": ${response.status}`);
  if (response.headers.get("content-type")?.toLowerCase().includes("text/html")) {
    throw new Error(`Expected hyphenation data for "${lang}", received HTML`);
  }
  const bytes = await response.arrayBuffer();
  // An explicit loadHyphenationData during a fetch wins.
  if (!hasHyphenationData(lang)) loadHyphenationData(lang, bytes);
}

/**
 * Fetch and load hyphenation trie data for one or more languages.
 *
 * Each language's trie is fetched from `${baseUrl}/${lang}.bin` and
 * loaded into the WASM module. Fetches are deduplicated — calling
 * this multiple times for the same language is safe and cheap.
 *
 * @param langs - Array of ISO 639-1 language codes
 * @param options.baseUrl - Base URL for `.bin` files. Defaults to
 *   the `hyphenation/` subdirectory next to the WASM module.
 *
 * @example
 * ```ts
 * await init();
 * await loadHyphenationLangs(["en", "de"]);
 * // Now layoutParagraph(..., { hyphenate: true, lang: "de" }) works
 * ```
 */
export async function loadHyphenationLangs(
  langs: string[],
  options?: { baseUrl?: string },
): Promise<void> {
  if (!_loadFn) throw new Error("knuth-plass-wrap: WASM not initialized. Call init() first.");
  const base = options?.baseUrl;
  await Promise.all(langs.map(async (tag) => {
    const lang = dictionaryFile(tag, base !== undefined);
    if (!lang) return;
    // Leave the template intact so consumer bundlers can discover and hash the files.
    const url = base !== undefined
      ? `${base.replace(/\/$/, "")}/${lang}.bin`
      : new URL(/* @vite-ignore */ `../../crates/hypher-dynamic/tries/${lang}.bin`, import.meta.url).href;
    const key = normalize(lang);
    const existing = pending.get(key);
    if (existing) {
      // WASM has one slot per key. Never report success for a different source.
      if (existing.url !== url) throw new Error(`Conflicting hyphenation sources for "${lang}"`);
      return existing.ready;
    }
    const ready = install(lang, url).finally(() => pending.delete(key));
    pending.set(key, { url, ready });
    return ready;
  }));
}
