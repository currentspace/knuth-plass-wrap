import { useLayoutEffect, useRef, type Dispatch, type RefObject } from "react";

import {
  scheduleAnalysis,
  type LayoutMetrics,
} from "../demo/layout-analysis";

export interface MetricAction {
  engine: "local" | "justif";
  metrics: LayoutMetrics;
  signature: string;
}

export function useLayoutMeasurement<ElementType extends HTMLElement>(
  rootRef: RefObject<ElementType | null>,
  width: number,
  elapsedMs: number | null,
  signature: string,
  engine: MetricAction["engine"],
  dispatch: Dispatch<MetricAction>,
): void {
  const sourceLink = useRef<HTMLAnchorElement | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const rich = root.querySelector<HTMLElement>("[data-kp-status]");
    sourceLink.current ??= root.querySelector("a");
    const measure = () => scheduleAnalysis(rich ?? root, width, elapsedMs, (metrics) => {
      dispatch({ engine, metrics, signature });
    }, sourceLink.current);
    let cancel = measure();
    if (!rich) return cancel;
    const observer = new MutationObserver(() => {
      cancel();
      cancel = measure();
    });
    observer.observe(rich, { subtree: true, attributes: true, attributeFilter: ["data-kp-status", "data-kp-line-index", "data-kp-auto"] });
    return () => { observer.disconnect(); cancel(); };
  }, [dispatch, elapsedMs, engine, rootRef, signature, width]);
}
