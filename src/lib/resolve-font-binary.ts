/**
 * Registers a font binary (ArrayBuffer) under a scoped @font-face name so the
 * browser renders text with the exact same bytes that HarfBuzz/harfrust shapes.
 *
 * The scoped name avoids conflicts with any other @font-face entries the page
 * may have for the same family (e.g. subsetted Google Fonts WOFF2 files).
 */

const _isBrowser =
  typeof document !== "undefined" && typeof FontFace !== "undefined";

let _counter = 0;
interface FontRegistration {
  name: string;
  ready: Promise<void>;
  /** Inspect after ready settles. Failed faces are never added to document.fonts. */
  readonly error: Error | null;
}

function registration(name: string, faces: FontFace[]): FontRegistration {
  let error: Error | null = null;
  const ready = Promise.all(faces.map((face) => face.load())).then(
    (loaded) => { for (const face of loaded) document.fonts.add(face); },
    (cause: unknown) => { error = cause instanceof Error ? cause : new Error(String(cause)); },
  );
  return { name, ready, get error() { return error; } };
}

const _cache = new WeakMap<ArrayBuffer, FontRegistration>();

/**
 * Register a font binary as an @font-face with a unique scoped family name.
 *
 * The same ArrayBuffer identity always returns the same scoped name.
 * The returned `ready` promise resolves once the FontFace is loaded and added
 * to `document.fonts`. Await it before measuring text with this font.
 *
 * @param family - Human-readable family name (used to build the scoped name)
 * @param binary - Full (non-subsetted) font file bytes (TTF/OTF/WOFF2)
 * @returns `{ name, ready }` — scoped family name and load promise
 */
export function registerFontBinary(
  family: string,
  binary: ArrayBuffer,
): FontRegistration {
  if (!_isBrowser) {
    return { name: family, ready: Promise.resolve(), error: null };
  }

  const cached = _cache.get(binary);
  if (cached) return cached;

  const bare = family.split(",")[0].trim().replace(/"/g, "");
  const id = ++_counter;
  const scopedName = `__kp_${bare}_${id}`;

  const face = new FontFace(scopedName, binary, {
    weight: "1 1000",
    stretch: "25% 200%",
  });
  const entry = registration(scopedName, [face]);
  _cache.set(binary, entry);
  return entry;
}

/**
 * Register multiple font binaries (one per weight) under a single scoped
 * @font-face family name. Used for static font families that ship separate
 * files per weight (e.g. `Roboto-Regular.woff2`, `Roboto-Bold.woff2`).
 *
 * Each entry becomes a separate FontFace with a narrow weight descriptor so
 * the browser selects the correct face for the CSS `font-weight`.
 *
 * @param family  - Human-readable family name
 * @param entries - Array of `{ binary, weight }` pairs
 * @returns `{ name, ready }` — scoped family name and a promise that resolves
 *          when all FontFaces are loaded
 */
export function registerFontBinaryMap(
  family: string,
  entries: { binary: ArrayBuffer; weight: number }[],
): FontRegistration {
  if (!_isBrowser) {
    return { name: family, ready: Promise.resolve(), error: null };
  }

  const bare = family.split(",")[0].trim().replace(/"/g, "");
  const id = ++_counter;
  const scopedName = `__kp_${bare}_${id}`;

  const faces = entries.map(({ binary, weight }) =>
    new FontFace(scopedName, binary, { weight: String(weight), stretch: "25% 200%" }),
  );
  return registration(scopedName, faces);
}
