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
      "A short column leaves fewer places to break a line. Compare how far each engine stretches the spaces.",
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
      "Both panes wrap one link across several lines alongside emphasis, bold text and unbreakable code. Compare the rendered link with the original DOM element.",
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
    criterion: "Website setup",
    local: "Enhance an HTML paragraph or render JSX with KnuthPlassParagraph. Font files are optional.",
    justif: "Call justify() on existing elements or use the automatic script to scan justified prose.",
  },
  {
    criterion: "Font measurement",
    local: "Measure CSS font stacks with browser probes or shape registered files in WASM with Harfrust.",
    justif: "Canvas and DOM probes measure the fonts selected by the browser. Font file access is optional.",
  },
  {
    criterion: "Links and handlers",
    local: "The original elements stay mounted. Existing refs and direct listeners survive line changes.",
    justif: "One cloned tree flows across lines. Put shared handlers on the paragraph or an ancestor.",
  },
  {
    criterion: "React and SSR",
    local: "React 19 renders the inline tree on the server. Hydration keeps the same elements while styles change.",
    justif: "The package can be imported on the server. Run the DOM enhancer in the browser on a subtree it can manage.",
  },
  {
    criterion: "Headless layout",
    local: "layoutRuns returns UTF-16 source ranges, chosen breaks and gap adjustments. Node can load the same WASM.",
    justif: "justif/core exposes item construction, line breaking and line layout. The caller supplies measurements.",
  },
  {
    criterion: "Hyphenation",
    local: "17 dictionaries for plain and rich text, per-run opt-outs, soft hyphens, <wbr> and <br>.",
    justif: "Rich text can use bundled patterns or a custom hyphenator. CSS can exclude individual spans.",
  },
  {
    criterion: "Inline styling",
    local: "Registered faces, emphasis, nowrap and sliced inline padding and borders. Margins use native wrapping.",
    justif: "Measures inline padding, sliced borders and font features. Horizontal margins can trigger native wrapping.",
  },
  {
    criterion: "Fitting a line",
    local: "TeX or web scoring, word spacing, tracking, optical margins, width-axis fitting and a final-line target.",
    justif: "Uses spacing, tracking, variable width, optical margins and a configurable last-line target.",
  },
  {
    criterion: "Scripts",
    local: "Rich text includes CJK break rules and browser-measured single-direction Arabic and Hebrew.",
    justif: "Supports CJK line rules and paragraphs entirely in RTL Arabic or Hebrew.",
  },
  {
    criterion: "When layout changes",
    local: "Watches width and font loads. Call refresh() for style changes and reattach after editing source HTML.",
    justif: "Watches width and font loads. Call rescan() for CSS changes and recreate the controller after editing.",
  },
  {
    criterion: "Geometry checks",
    local: "The rich adapter checks line membership and width within 1 CSS px. Mismatches restore native wrapping.",
    justif: "The DOM writer checks rendered geometry and can correct spacing. Unsupported paragraphs keep native layout.",
  },
] as const;
