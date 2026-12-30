import { useMemo, useState, type ReactNode } from "react";
import { KnuthPlassParagraph } from "../react/KnuthPlassParagraph";

const widthAxis = { min: 96, max: 104 };
const prose = (
  <>“Good typography,” said the <a href="#architecture">editor of this article</a>, “lets the words speak.” A <strong>well chosen</strong> typeface, a quiet margin, and a steady rhythm can change how we read.</>
);
const samples = [
  {
    label: "Roboto Flex", lang: "en", family: '"Lab Roboto Flex", sans-serif', content: prose,
    note: "Watch the opening quote against the left rule. Each line can use a different width from 96 to 104 on the font’s width axis.",
  },
  {
    label: "CSS stack", lang: "en", family: "Georgia, Cambria, serif", content: prose,
    note: "The browser chooses Georgia, Cambria or its default serif. The solver measures the selected fonts, including the bold phrase, on this device.",
  },
  {
    label: "Japanese", lang: "ja", family: "serif",
    content: <>「読みやすい文章」では、<a href="#architecture">文字の間隔</a>と行の長さが重要です。段落全体を考えながら、自然な位置で改行します。</>,
    note: "The brackets and commas stay with adjacent text. Select across the link to check that the original characters survive line changes.",
  },
  {
    label: "Chinese", lang: "zh-Hans", family: "serif",
    content: <>中文排版非常有趣。我们可以在不同宽度的栏中显示这些文字，并且保留原来的链接和强调。调整栏宽，观察每行的标点和字距。</>,
    note: "The solver shares extra width among legal character boundaries. No spaces or hyphens are inserted into the source.",
  },
  {
    label: "Korean", lang: "ko", family: "sans-serif",
    content: <>한글 문장에서 단어와 문장 부호를 자연스럽게 표시합니다. 긴 문장에서는 줄 바꿈이 중요합니다. 폭을 바꾸어 글자 사이의 간격을 확인하세요.</>,
    note: "Word spaces and permitted breaks between syllables both contribute to the line fit.",
  },
  {
    label: "Arabic", lang: "ar", family: "serif",
    content: <>الطباعة الجيدة تجعل قراءة <a href="#architecture">النصوص الطويلة</a> أكثر سهولة وتساعد القارئ على متابعة الكلمات في السطر التالي.</>,
    note: "The browser shapes each Arabic word with its joining forms intact. Only spaces between words are adjusted.",
  },
  {
    label: "Hebrew", lang: "he", family: "sans-serif",
    content: <>טיפוגרפיה טובה מסייעת לקורא לעקוב אחרי המילים ומאפשרת קריאה שוטפת ונעימה לאורך זמן.</>,
    note: "The paragraph reads from right to left. The source stays in logical order for selection and copying.",
  },
];

export function TypographyLab(): ReactNode {
  const [sample, setSample] = useState(samples[0]);
  const [width, setWidth] = useState(385);
  const [optical, setOptical] = useState(true);
  const [expand, setExpand] = useState(true);
  const typography = useMemo(() => ({ fontFamily: sample.family }), [sample]);
  const variable = sample === samples[0];
  const rtl = sample.lang === "ar" || sample.lang === "he";
  return (
    <section className="lab-section type-study" id="typography" aria-labelledby="type-title">
      <div className="section-heading">
        <div>
          <span className="section-number">Web typography / Rich text</span>
          <h2 id="type-title">Read across scripts</h2>
        </div>
        <p>Try the same English paragraph with a variable font and your browser’s serif stack. Switch languages to see where each line can break.</p>
      </div>
      <div className="type-tabs" role="group" aria-label="Typography sample">
        {samples.map((entry) => (
          <button key={entry.label} aria-pressed={sample === entry} onClick={() => { setSample(entry); }}>
            {entry.label}
          </button>
        ))}
      </div>
      <div className="type-sheet">
        <div className="type-column" style={{ maxWidth: width }}>
          <KnuthPlassParagraph
            key={sample.label}
            lang={sample.lang}
            dir={rtl ? "rtl" : "ltr"}
            style={typography}
            font={variable ? "/fonts/RobotoFlex-VariableFont.ttf" : undefined}
            hz={variable && expand ? widthAxis : undefined}
            opticalMargin={sample.lang === "en" && optical}
          >
            {sample.content}
          </KnuthPlassParagraph>
        </div>
        <div className="type-controls">
          <div role="status">
            <span className="type-enhanced">Enhanced</span>
            <span className="type-native">Native fallback</span>
            <span className="type-loading">Measuring</span>
            {" · "}{variable ? "Registered font" : "Browser fonts"}
          </div>
          <h3>{sample.label}</h3>
          <p>{sample.note}</p>
          <div role="group" aria-label="Maximum column width">
            {[265, 320, 385, 420].map((w) => (
              <button key={w} aria-pressed={width === w} onClick={() => { setWidth(w); }}>{w} px</button>
            ))}
          </div>
          {sample.lang === "en" && (
            <label><input type="checkbox" checked={optical} onChange={() => { setOptical(!optical); }} /> Hang punctuation</label>
          )}
          {variable && (
            <label><input type="checkbox" checked={expand} onChange={() => { setExpand(!expand); }} /> Adjust glyph width</label>
          )}
        </div>
      </div>
    </section>
  );
}
