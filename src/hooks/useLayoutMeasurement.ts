import { useLayoutEffect, type Dispatch, type RefObject } from "react";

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
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    return scheduleAnalysis(root, width, elapsedMs, (metrics) => {
      dispatch({ engine, metrics, signature });
    });
  }, [dispatch, elapsedMs, engine, rootRef, signature, width]);
}
