// Preparing a face can suspend. Only a committed view should change the
// document's font set. Explicit public registrations last for the page.
const browser = typeof document !== "undefined" && typeof FontFace !== "undefined";
let serial = 0;

interface FontRegistration {
  name: string;
  ready: Promise<void>;
  readonly error: Error | null;
}

function prepare(name: string, faces: FontFace[]) {
  let users = 0;
  let error: Error | null = null;
  const ready = Promise.all(faces.map((face) => face.load())).then(
    () => undefined,
    (cause: unknown) => { error = cause instanceof Error ? cause : new Error(String(cause)); },
  );
  return {
    name, ready, faces,
    get error() { return error; },
    retain() {
      if (++users === 1) for (const face of faces) document.fonts.add(face);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--users === 0) for (const face of faces) document.fonts.delete(face);
      };
    },
  };
}

type Prepared = ReturnType<typeof prepare>;
const singles = new WeakMap<ArrayBuffer, Map<string, Prepared>>();

function scopedName(family: string) {
  const bare = family.split(",")[0].trim().replace(/"/g, "");
  return `__kp_${bare}_${++serial}`;
}

/** @internal Share loaded faces only when their CSS descriptors match. */
export function prepareFontBinary(family: string, binary: ArrayBuffer, style = "normal"): Prepared {
  const styles = singles.get(binary) ?? new Map<string, Prepared>();
  const cached = styles.get(style);
  if (cached) return cached;
  const name = scopedName(family);
  const entry = prepare(name, [new FontFace(name, binary, {
    style, weight: "1 1000", stretch: "25% 200%",
  })]);
  styles.set(style, entry);
  singles.set(binary, styles);
  return entry;
}

/** @internal Each static font has its own CSS weight in the shared family. */
export function prepareFontBinaryMap(
  family: string,
  entries: { binary: ArrayBuffer; weight: number }[],
): Prepared {
  const name = scopedName(family);
  return prepare(name, entries.map(({ binary, weight }) =>
    new FontFace(name, binary, { weight: String(weight), stretch: "25% 200%" }),
  ));
}

const permanent = new WeakMap<Prepared, FontRegistration>();
function register(entry: Prepared): FontRegistration {
  const cached = permanent.get(entry);
  if (cached) return cached;
  const ready = entry.ready.then(() => { if (!entry.error) entry.retain(); });
  const result = { name: entry.name, ready, get error() { return entry.error; } };
  permanent.set(entry, result);
  return result;
}

/** Register a scoped face for the page. Await ready before measuring.
 * The same ArrayBuffer identity returns the same registration. */
export function registerFontBinary(family: string, binary: ArrayBuffer): FontRegistration {
  if (!browser) return { name: family, ready: Promise.resolve(), error: null };
  return register(prepareFontBinary(family, binary));
}

/** Register a scoped static family with one binary per CSS weight. */
export function registerFontBinaryMap(
  family: string,
  entries: { binary: ArrayBuffer; weight: number }[],
): FontRegistration {
  if (!browser) return { name: family, ready: Promise.resolve(), error: null };
  return register(prepareFontBinaryMap(family, entries));
}
