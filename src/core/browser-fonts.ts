import { prepareFontBinary } from "../lib/resolve-font-binary.js";
import { fontSource } from "./font-source.js";

export interface Face {
  data: ArrayBuffer;
  face: FontFace;
}

export function acquireFace(source: string | ArrayBuffer, style = "normal"): { ready: Promise<Face>; release: () => void } {
  const asset = fontSource(source);
  const releaseSource = asset.retain();
  let released = false;
  let releaseFace: (() => void) | undefined;
  const ready = asset.ready.then(async (data) => {
    if (data instanceof Error) throw data;
    const registration = prepareFontBinary("web", data, style);
    await registration.ready;
    if (registration.error) throw registration.error;
    if (!released) releaseFace = registration.retain();
    return { data, face: registration.faces[0] };
  }).catch((error: unknown) => {
    asset.forget();
    releaseSource();
    throw error;
  });
  return {
    ready,
    release() {
      released = true;
      releaseFace?.();
      releaseSource();
    },
  };
}

export function contentWidth(css: CSSStyleDeclaration): number {
  const width = parseFloat(css.width);
  if (css.boxSizing !== "border-box") return width;
  return width - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
    - parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth);
}
