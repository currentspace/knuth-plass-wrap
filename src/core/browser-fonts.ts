import { ensureRawFont } from "../lib/decode-woff2.js";

export interface Face {
  data: ArrayBuffer;
  face: FontFace;
}
let serial = 0;
interface Entry { ready: Promise<Face>; users: number }
const byStyle = new Map<string, Map<string | ArrayBuffer, Entry>>();

async function loadFace(source: string | ArrayBuffer, style: string): Promise<Face> {
  let bytes: ArrayBuffer;
  if (typeof source === "string") {
    const response = await fetch(source);
    if (!response.ok) throw new Error(`Font request failed (${response.status})`);
    bytes = await response.arrayBuffer();
  } else {
    bytes = source;
  }
  const data = await ensureRawFont(bytes);
  const face = new FontFace(`__kp_web_${++serial}`, data, { style, weight: "1 1000", stretch: "25% 200%" });
  await face.load();
  document.fonts.add(face);
  return { data, face };
}

export function acquireFace(source: string | ArrayBuffer, style = "normal"): { ready: Promise<Face>; release: () => void } {
  const faces = byStyle.get(style) ?? new Map<string | ArrayBuffer, Entry>();
  byStyle.set(style, faces);
  const entry = faces.get(source) ?? { ready: loadFace(source, style), users: 0 };
  faces.set(source, entry);
  entry.users++;
  return {
    ready: entry.ready,
    release: () => {
      if (--entry.users === 0) {
        // A React ref can be reattached in the same commit. Let the new
        // view reuse the in-flight request before releasing the last face.
        void entry.ready.then(({ face }) => {
          if (!entry.users) {
            faces.delete(source);
            document.fonts.delete(face);
          }
        }, () => { if (!entry.users) faces.delete(source); });
      }
    },
  };
}

export function contentWidth(css: CSSStyleDeclaration): number {
  const width = parseFloat(css.width);
  if (css.boxSizing !== "border-box") return width;
  return width - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
    - parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth);
}
