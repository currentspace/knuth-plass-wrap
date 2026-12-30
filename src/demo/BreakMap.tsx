import type { ReactNode } from "react";

function positions(lines: string[]): Set<number> {
  const breaks = new Set<number>();
  let offset = 0;
  // A line end is a position in the source, independent of the line
  // number the other renderer assigned it. Omit the paragraph end.
  for (const line of lines.slice(0, -1)) {
    offset += Array.from(line).length;
    breaks.add(offset);
  }
  return breaks;
}

export function BreakMap({ local, justif, text }: {
  local: string[];
  justif: string[];
  text: string;
}): ReactNode {
  const source = text.replace(/[\s\u00ad\u200b\u2060]/gu, "");
  if (!local.length || !justif.length || !source) return null;
  if (local.join("") !== source || justif.join("") !== source) {
    return <p className="break-map">The rendered text could not be aligned with the source.</p>;
  }
  const length = Array.from(source).length;
  const a = positions(local);
  const b = positions(justif);
  const all = [...new Set([...a, ...b])].sort((x, y) => x - y);
  const shared = all.filter((offset) => a.has(offset) && b.has(offset)).length;
  return (
    <section className="break-map" aria-label="Line break comparison"
      data-shared={shared} data-breaks={all.length}>
      <div>
        <h3>Where the lines break</h3>
        <p>{all.length ? <><b>{shared} of {all.length}</b> distinct break positions match.</> :
          "Both paragraphs fit on one line."}</p>
      </div>
      <div>
        <div className="break-plot" aria-hidden="true">
          <span>A</span><span>B</span>
          <div>
            {all.map((offset) => (
              <i key={offset} data-a={a.has(offset)} data-b={b.has(offset)}
                style={{ left: String(100 * offset / length) + "%" }} />
            ))}
          </div>
        </div>
        <p>Each tick marks a line end in the source text. A joined tick means both engines broke at the same character. Spaces and generated hyphens are excluded.</p>
      </div>
    </section>
  );
}
