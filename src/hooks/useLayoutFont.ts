import { useInsertionEffect } from "react";
import { retainFont } from "../core/font-pool.js";

/** A suspended or abandoned render must never allocate an orphaned WASM handle. */
export function useLayoutFont(data: ArrayBuffer | null): void {
  useInsertionEffect(() => {
    if (data?.byteLength) return retainFont(data);
  }, [data]);
}
