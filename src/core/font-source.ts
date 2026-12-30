import { ensureRawFont } from "../lib/decode-woff2.js";

// The network request and WOFF2 decode depend on the source, not the CSS
// descriptors. The resulting ArrayBuffer identity also keys the WASM pool.
interface FontSource {
  ready: Promise<ArrayBuffer | Error>;
  retain(): () => void;
  forget(): void;
}

const urls = new Map<string, FontSource>();
const binaries = new WeakMap<ArrayBuffer, FontSource>();

async function read(source: string | ArrayBuffer): Promise<ArrayBuffer> {
  if (typeof source !== "string") return ensureRawFont(source);
  const response = await fetch(source);
  if (!response.ok) throw new Error(`Font request failed (${response.status})`);
  return ensureRawFont(await response.arrayBuffer());
}

export function fontSource(source: string | ArrayBuffer): FontSource {
  const cached = typeof source === "string" ? urls.get(source) : binaries.get(source);
  if (cached) return cached;

  let users = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const entry: FontSource = {
    ready: read(source).catch((cause: unknown) => cause instanceof Error ? cause : new Error(String(cause))),
    forget() {
      clearTimeout(expiry);
      if (typeof source === "string") {
        if (urls.get(source) === entry) urls.delete(source);
      } else if (binaries.get(source) === entry) binaries.delete(source);
    },
    retain() {
      clearTimeout(expiry);
      users++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--users === 0 && typeof source === "string") {
          // A ref can be reattached in the same commit.
          queueMicrotask(() => { if (!users) entry.forget(); });
        }
      };
    },
  };
  if (typeof source === "string") {
    urls.set(source, entry);
    // Suspense needs a stable promise until commit. Abandoned renders have
    // no effect cleanup, so a settled request with no owners must expire.
    void entry.ready.then(() => {
      if (users || urls.get(source) !== entry) return;
      expiry = setTimeout(() => entry.forget(), 30_000);
      if (typeof expiry === "object") expiry.unref();
    });
  } else {
    binaries.set(source, entry);
  }
  return entry;
}
