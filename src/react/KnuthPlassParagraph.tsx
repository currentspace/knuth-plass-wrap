import {
  Children, cloneElement, Fragment, isValidElement, useMemo, useSyncExternalStore,
  type ComponentPropsWithoutRef, type ReactNode,
} from "react";
import { attachParagraph, type RichParagraphOptions, type RichStatus } from "../core/rich.js";
import { supportedInline } from "../core/rich-dom.js";
import { splitUnits } from "../core/runs.js";

export interface KnuthPlassParagraphProps extends ComponentPropsWithoutRef<"p">, RichParagraphOptions {
  /** Set a fixed CSS width. By default the paragraph follows its containing block. */
  lineWidth?: number;
}

function prepare(children: ReactNode): { supported: boolean; content: ReactNode } {
  const state = { supported: true };
  function visit(node: ReactNode): ReactNode {
    if (node === null || node === undefined || typeof node === "boolean") return node;
    if (typeof node === "string" || typeof node === "number" || typeof node === "bigint") {
      let offset = 0;
      return splitUnits(String(node)).map((text) => {
        const key = offset;
        offset += text.length;
        return <span key={key} data-kp-unit="" style={{ pointerEvents: "none" }}>{text}</span>;
      });
    }
    if (!isValidElement<ComponentPropsWithoutRef<"span">>(node) ||
        (node.type !== Fragment && (typeof node.type !== "string" || !supportedInline(node.type))) ||
        node.props.dangerouslySetInnerHTML || node.props.contentEditable) {
      state.supported = false;
      return node;
    }
    if (node.type === "br" || node.type === "wbr") return node;
    // Clone descriptors once per source change, never per line. React retains
    // the original keys, refs, handlers and host elements during reconciliation.
    // eslint-disable-next-line @eslint-react/no-clone-element, @eslint-react/no-children-map -- only intrinsic elements and fragments pass the guard
    return cloneElement(node, undefined, Children.map(node.props.children, visit));
  }
  // eslint-disable-next-line @eslint-react/no-children-map -- preserve scoped child keys when expanding text into units
  const content = Children.map(children, visit);
  return { ...state, content };
}

const loading: RichStatus = { status: "loading", layout: null, reason: null };
function createStore(options: KnuthPlassParagraphProps) {
  let current = loading;
  const listeners = new Set<() => void>();
  return {
    source: prepare(options.children),
    style: options.style,
    className: options.className,
    dir: options.dir,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => current,
    attach: (node: HTMLParagraphElement | null) => {
      if (!node) return;
      const controller = attachParagraph(node, options, true, (next) => {
        current = next;
        for (const listener of listeners) listener();
      });
      return () => { controller.destroy(); };
    },
  };
}

/** An SSR-safe semantic paragraph. The complete content is visible from first paint. */
export function KnuthPlassParagraph({
  font, fonts, lang, dir, lineWidth, profile, measurement, hz, opticalMargin, spacing, hyphenate, tracking, lastLineMinWidth, similarityDemerits, style, className, children, ...props
}: KnuthPlassParagraphProps): ReactNode {
  const store = useMemo(
    () => createStore({ font, fonts, lang, dir, profile, measurement, hz, opticalMargin, spacing, hyphenate, tracking, lastLineMinWidth, similarityDemerits, children, style, className }),
    [font, fonts, lang, dir, profile, measurement, hz, opticalMargin, spacing, hyphenate, tracking, lastLineMinWidth, similarityDemerits, children, style, className],
  );
  const native = !store.source.supported || !!props.dangerouslySetInnerHTML || !!props.contentEditable;
  const state = useSyncExternalStore(store.subscribe, store.snapshot, () => loading);
  return (
    <p
      {...props}
      lang={lang}
      dir={store.dir}
      className={store.className}
      style={lineWidth === undefined ? store.style : { ...store.style, width: lineWidth, boxSizing: "content-box" }}
      ref={native ? undefined : store.attach}
      data-kp-status={native ? "native" : state.status}
      data-kp-reason={native ? "unsupported-content" : state.reason?.code}
      data-kp-message={state.reason?.message}
    >
      {native ? children : store.source.content}
    </p>
  );
}
