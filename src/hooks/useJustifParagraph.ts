import {
  useLayoutEffect,
  type Dispatch,
  type RefObject,
} from "react";
import {
  justify,
  type JustifyOptions,
} from "justif";
import { hyphenateEnUS } from "justif/hyphenate/en-us";

import { scheduleAnalysis } from "../demo/layout-analysis";
import type { MetricAction } from "./useLayoutMeasurement";

type ComparisonProfile = "controlled" | "product";

interface JustifParagraphOptions {
  elementRef: RefObject<HTMLParagraphElement | null>;
  statusRef: RefObject<HTMLSpanElement | null>;
  html: string;
  width: number;
  hyphenate: boolean;
  profile: ComparisonProfile;
  signature: string;
  dispatch: Dispatch<MetricAction>;
}

function writeStatus(
  statusElement: HTMLSpanElement | null,
  value: string,
): void {
  if (!statusElement) return;
  statusElement.dataset.state = value.startsWith("enhanced") ? "ready" : "busy";
  const label = statusElement.querySelector<HTMLElement>("[data-status-label]");
  if (label) label.textContent = value;
}

export function useJustifParagraph({
  elementRef,
  statusRef,
  html,
  width,
  hyphenate,
  profile,
  signature,
  dispatch,
}: JustifParagraphOptions): void {
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!element) return;

    element.innerHTML = html;
    const sourceLink = element.querySelector("a");
    writeStatus(statusRef.current, "enhancing");
    let cancelled = false;
    let cancelAnalysis: () => void = () => {
      // No animation frame has been scheduled yet.
    };
    let elapsedMs: number | null = null;

    const analyze = (): void => {
      cancelAnalysis();
      cancelAnalysis = scheduleAnalysis(element, width, elapsedMs, (metrics) => {
        dispatch({ engine: "justif", metrics, signature });
      }, sourceLink);
    };

    const sharedOptions: JustifyOptions = {
      hyphenate: hyphenate ? hyphenateEnUS : undefined,
      observeResize: false,
      onRelayout: analyze,
      onSkip: (_paragraph, reason) => {
        if (!cancelled) {
          writeStatus(statusRef.current, `native fallback · ${reason}`);
        }
      },
    };
    const options: JustifyOptions =
      profile === "controlled"
        ? {
            ...sharedOptions,
            protrusion: false,
            hangingPunctuation: false,
            expansion: false,
            tracking: false,
            lastLineMinWidth: 0,
            lastLineFit: 0,
            spacing: {
              stretch: 0.5,
              shrink: 0.2,
              pull: 0,
              boundaryShrink: 1,
            },
            adjDemerits: 3000,
            doubleHyphenDemerits: 3000,
            finalHyphenDemerits: 0,
          }
        : sharedOptions;

    const started = performance.now();
    const controller = justify(element, options);
    elapsedMs = performance.now() - started;
    writeStatus(
      statusRef.current,
      element.hasAttribute("data-justif") ? "enhanced" : "native fallback",
    );
    analyze();

    void controller.ready
      .then(() => {
        if (cancelled) return;
        writeStatus(
          statusRef.current,
          element.hasAttribute("data-justif") ? "enhanced" : "native fallback",
        );
        analyze();
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          writeStatus(
            statusRef.current,
            error instanceof Error ? error.message : "enhancement failed",
          );
        }
      });

    return () => {
      cancelled = true;
      cancelAnalysis();
      controller.destroy();
    };
  }, [
    dispatch,
    elementRef,
    html,
    hyphenate,
    profile,
    signature,
    statusRef,
    width,
  ]);
}
