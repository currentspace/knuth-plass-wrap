import { createElement as h, Fragment } from "react";
import { KnuthPlassParagraph } from "knuth-plass-wrap/react";

export const options = {
  font: "/body.ttf",
  fonts: [{ family: "Mono", source: "/mono.ttf", weight: 400 }],
};

function CustomLink() {
  return h("a", { href: "#other" }, "Opaque link");
}

export function article(ref, onClick) {
  return h(Fragment, null,
    h(KnuthPlassParagraph, { ...options, id: "article" },
      "Read the ",
      h("a", { id: "paper", href: "#read", ref, onClick, "aria-label": "Paper" },
        "original paper with ", h("em", null, "real emphasis"),
        " and a long description of what happens when a link breaks across multiple lines"),
      " and a ", h("strong", null, "strong statement"), " with ",
      h("code", { style: { whiteSpace: "nowrap", font: "16px Mono" } }, "some code"),
      " as a little extra.", h("br"), h(Fragment, { key: "end" }, "Part ", 2, ".")),
    h(KnuthPlassParagraph, { ...options, id: "opaque" }, h(CustomLink)),
    h(KnuthPlassParagraph, { ...options, id: "missing", font: "/missing.ttf" }, "Still readable"),
  );
}
