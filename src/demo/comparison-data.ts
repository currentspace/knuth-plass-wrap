export interface ComparisonFont {
  id: string;
  label: string;
  family: string;
  fileUrl: string;
  fileLabel: string;
  size: number;
  weight: number;
  hasWidthAxis: boolean;
  hzRange?: { min: number; max: number };
}

export interface ComparisonCase {
  id: string;
  number: string;
  label: string;
  shortLabel: string;
  description: string;
  text: string;
  html?: string;
  recommendedFont: string;
  recommendedWidth: number;
  signal: string;
}

export const COMPARISON_FONTS: ComparisonFont[] = [
  {
    id: "literata",
    label: "Literata",
    family: "Lab Literata",
    fileUrl: "/fonts/Literata[opsz,wght].ttf",
    fileLabel: "Literata[opsz,wght].ttf",
    size: 18,
    weight: 400,
    hasWidthAxis: false,
  },
  {
    id: "roboto-flex",
    label: "Roboto Flex",
    family: "Lab Roboto Flex",
    fileUrl: "/fonts/RobotoFlex-VariableFont.ttf",
    fileLabel: "RobotoFlex-VariableFont.ttf",
    size: 17,
    weight: 400,
    hasWidthAxis: true,
    hzRange: { min: 98, max: 102 },
  },
  {
    id: "eb-garamond",
    label: "EB Garamond",
    family: "Lab EB Garamond",
    fileUrl: "/fonts/EBGaramond[wght].ttf",
    fileLabel: "EBGaramond[wght].ttf",
    size: 19,
    weight: 400,
    hasWidthAxis: false,
  },
  {
    id: "source-sans",
    label: "Source Sans 3",
    family: "Lab Source Sans 3",
    fileUrl: "/fonts/SourceSans3[wght].ttf",
    fileLabel: "SourceSans3[wght].ttf",
    size: 17,
    weight: 400,
    hasWidthAxis: false,
  },
];

export const COMPARISON_CASES: ComparisonCase[] = [
  {
    id: "balanced",
    number: "01",
    label: "Balanced editorial prose",
    shortLabel: "Editorial",
    description:
      "A conventional paragraph with enough choices for global line breaking to matter.",
    text:
      "The problem of breaking a paragraph into lines of approximately equal length has been important since the invention of movable type. A locally convenient break can make the following line conspicuously loose, so a good compositor considers the paragraph as a connected whole rather than a stack of isolated decisions. The resulting differences are often quiet, but they accumulate into a more even field of text.",
    recommendedFont: "literata",
    recommendedWidth: 420,
    signal: "Look for steadier word spaces across the middle lines.",
  },
  {
    id: "narrow",
    number: "02",
    label: "Narrow-measure pressure",
    shortLabel: "Narrow",
    description:
      "A source-grounded stress case where the local engine and greedy wrapping choose visibly different endings.",
    text:
      "Typography is the art and technique of arranging type to make written language legible, readable, and appealing when displayed. The arrangement of type involves selecting typefaces, point sizes, line lengths, line spacing, and letter spacing, and adjusting the space between pairs of letters.",
    recommendedFont: "literata",
    recommendedWidth: 250,
    signal: "Watch the sequence beginning with “involves selecting typefaces.”",
  },
  {
    id: "hyphenation",
    number: "03",
    label: "Long-word rescue",
    shortLabel: "Hyphens",
    description:
      "Long technical words expose the cost of a poor breakpoint and the value of language-specific hyphenation.",
    text:
      "Internationalization and electroencephalography are unusually demanding words in a narrow measure. A robust paragraph formatter must decide whether to hyphenate them, tolerate a looser neighboring line, or use its emergency strategy without silently losing text.",
    recommendedFont: "roboto-flex",
    recommendedWidth: 320,
    signal: "Toggle hyphenation and compare line count, endings, and overflow.",
  },
  {
    id: "variable",
    number: "04",
    label: "Variable-width microtype",
    shortLabel: "Width axis",
    description:
      "Roboto Flex provides a real wdth axis, letting both projects spend a small amount of glyph expansion or contraction.",
    text:
      "Microtypography works best when no single adjustment announces itself. Tiny changes to glyph width can reduce the pressure placed on word spaces, preserve a better breakpoint, and make a justified paragraph feel calmer without making the letters look mechanically stretched.",
    recommendedFont: "roboto-flex",
    recommendedWidth: 338,
    signal: "Use Product features, then toggle back to Matched flex.",
  },
  {
    id: "inline",
    number: "05",
    label: "Inline semantics",
    shortLabel: "Rich HTML",
    description:
      "Both panes receive the same emphasis, link, bold text and unbreakable code. The local renderer keeps the original elements as the measure changes.",
    text:
      "A production article may combine emphasis, a link to the original source with a description long enough to cross several lines, strong warnings, and an unbreakable white-space token inside one paragraph. Line breaking is only useful if those semantics, selection behavior, and accessible relationships survive the layout pass.",
    html:
      'A production article may combine <em>emphasis</em>, <a href="https://github.com/lyallcooper/justif" target="_blank" rel="noreferrer">a link to the original source with a description long enough to cross several lines</a>, <strong>strong warnings</strong>, and an unbreakable <code>white-space token</code> inside one paragraph. Line breaking is only useful if those semantics, selection behavior, and accessible relationships survive the layout pass.',
    recommendedFont: "source-sans",
    recommendedWidth: 400,
    signal: "Resize the paragraph and select text across the link in either pane.",
  },
  {
    id: "punctuation",
    number: "06",
    label: "Punctuation at the edge",
    shortLabel: "Punctuation",
    description:
      "Quotes, commas, dashes, and full stops make optical margin alignment visible.",
    text:
      "“Good margins,” the compositor said, “should feel calm rather than mathematically fenced.” Punctuation carries little visual mass, yet a quote or comma sitting fully inside the measure can make the edge appear indented. Hanging that mark slightly beyond the boundary restores the optical line without changing the words.",
    recommendedFont: "eb-garamond",
    recommendedWidth: 360,
    signal: "Enable Product features and use the edge rulers as a reference.",
  },
];

export const COMPARISON_ROWS = [
  {
    criterion: "Primary input",
    local: "Text, styled runs or inline HTML with supplied font files",
    justif: "Existing HTML + its computed browser styles",
  },
  {
    criterion: "Measurement",
    local: "Harfrust shaping inside Rust/WASM",
    justif: "Canvas measurement, DOM probes, then correction passes",
  },
  {
    criterion: "Output",
    local: "Line records, responsive React or enhanced HTML with the original links",
    justif: "One cloned semantic tree that flows across lines",
  },
  {
    criterion: "Break model",
    local: "UAX #14 units → boxes, glue, penalties → active-node DP",
    justif: "Styled DOM runs → boxes, glue, penalties → multi-pass DP",
  },
  {
    criterion: "Microtype",
    local: "Word spacing and optional per-line width adjustment for plain text",
    justif: "Word spacing, wdth expansion, tracking, protrusion, hanging punctuation, last-line fit",
  },
  {
    criterion: "Failure posture",
    local: "Native text when font coverage or line fit fails in the browser adapters",
    justif: "Unsupported paragraphs stay on native browser layout",
  },
  {
    criterion: "Best fit",
    local: "Headless layout, canvas/SVG, controlled font pipelines",
    justif: "Editorial HTML that must retain normal browser semantics",
  },
] as const;
