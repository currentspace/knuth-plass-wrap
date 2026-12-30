import { layoutParagraph, layoutParagraphWithFont, registerLayoutFont, unregisterLayoutFont } from "./wasm.js";
import type { HzLine, LayoutOptions, Line } from "./types.js";

const pool = new WeakMap<ArrayBuffer, { handle: number; owners: number }>();

/** The last lease releases the handle and all its font-specific caches. */
export function retainFont(data: ArrayBuffer): () => void {
  let entry = pool.get(data);
  if (!entry) {
    entry = { handle: registerLayoutFont(data), owners: 0 };
    pool.set(data, entry);
  }
  entry.owners++;
  const lease = entry;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--lease.owners === 0) {
      pool.delete(data);
      unregisterLayoutFont(lease.handle);
    }
  };
}

export function layoutWithSharedFont(data: ArrayBuffer, options: LayoutOptions): Line[] | HzLine[] {
  const entry = pool.get(data);
  if (entry) return layoutParagraphWithFont(entry.handle, options);
  if (typeof document === "undefined") return layoutParagraph(data, options);

  // Sibling React renders can share their first layout. A synchronous commit
  // acquires its own lease. Yielded or abandoned work leaves no orphan handle.
  const release = retainFont(data);
  queueMicrotask(release);
  return layoutParagraphWithFont(retainedHandle(data), options);
}

export function retainedHandle(data: ArrayBuffer): number {
  const entry = pool.get(data);
  if (!entry) throw new Error("Font has not been retained");
  return entry.handle;
}
