export type {
  Line,
  HzLine,
  LayoutOptions,
  InitInput,
  BinaryData,
} from "./types.js";

export {
  init,
  isReady,
  layoutParagraph,
  layoutParagraphWithFont,
  measureWord,
  registerLayoutFont,
  unregisterLayoutFont,
} from "./wasm.js";

export {
  SPACE_SHRINK_RATIO,
  LINE_PENALTY,
  SIMILAR_DEM,
  WIDOW_PENALTY,
  HYPHEN_PENALTY,
  FLAG_DEM,
  FIT_DEM,
  HZ_TARGET_PCT,
  INF,
  INF_BAD,
} from "./constants.js";

export {
  loadHyphenationData,
  loadHyphenationLangs,
  hasHyphenationData,
} from "./hyphenation.js";

export {
  registerFontBinary,
  registerFontBinaryMap,
} from "../lib/resolve-font-binary.js";

export { isWoff2, ensureRawFont } from "../lib/decode-woff2.js";
export { lineStyle } from "./line-style.js";
export { enhanceParagraph } from "./enhance.js";
export type { ParagraphController, ParagraphOptions } from "./enhance.js";
export { layoutRuns } from "./runs.js";
export type {
  TextRun, BreakRun, ChosenBreak, RunFragment, RichLine, RichLayoutOptions, RichLayoutResult,
} from "./runs.js";
export { enhanceRichParagraph } from "./rich.js";
export type {
  RichFont, RichParagraphOptions, RichParagraphController, RichStatus, RichFallback,
} from "./rich.js";
