import { layoutParagraph, layoutParagraphWithFont, registerLayoutFont, unregisterLayoutFont } from "./wasm.js";
import type { HzLine, LayoutOptions, Line } from "./types.js";

const pool = new WeakMap<ArrayBuffer, { handle: number; owners: number }>();

/** Share a registered handle only while committed views are using these bytes. */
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
  return entry ? layoutParagraphWithFont(entry.handle, options) : layoutParagraph(data, options);
}
