/**
 * 画布上的查找高亮：作为 canvasOverlay 的一员放进画布（写在批注标记前面），自己只是一个
 * 不可见的锚点，借它拿到画布节点；高亮走 CSS Custom Highlight，不往画布里加任何可见节点，
 * 也不挡鼠标（不影响点对象、拖框、批注标记）。
 */
import { useMemo, useState } from "react";
import { OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX } from "../constants";
import { resolveParagraphRanges, skipDecorations } from "../officeFindDom";
import { useOfficeFindPainter, type OfficeFindResolver } from "../useOfficeFindPainter";
import { PPTX_FIND_AREA } from "./pptxFindMatches";
import type { PptxFindController } from "./usePptxFind";

const RUN_ID_ATTR = "data-run-id";
const EDITABLE_SELECTOR = "[contenteditable='true'], [contenteditable='']";

interface PptxFindCanvasLayerProps {
  find: PptxFindController;
  slideIndex: number;
  /** 区分同时打开的多个编辑器（分屏）。 */
  ownerKey: string;
}

/** 画布里某个 run 所在的可编辑段落。 */
function paragraphLocator(canvas: HTMLElement) {
  const byRun = new Map<string, Element>();
  for (const span of Array.from(canvas.querySelectorAll(`[${RUN_ID_ATTR}]`))) {
    const id = span.getAttribute(RUN_ID_ATTR);
    if (id && !byRun.has(id)) byRun.set(id, span);
  }
  return (runId: string) => byRun.get(runId)?.closest(EDITABLE_SELECTOR) ?? null;
}

export function PptxFindCanvasLayer({ find, slideIndex, ownerKey }: PptxFindCanvasLayerProps) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const { settled, result, current } = find;

  const resolve = useMemo<OfficeFindResolver | null>(() => {
    if (!settled) return null;
    const refs = result.matches.filter(
      (match) => match.slideIndex === slideIndex && match.area === PPTX_FIND_AREA.SLIDE,
    );
    if (refs.length === 0) return null;
    return (canvas) =>
      resolveParagraphRanges(
        refs,
        current,
        paragraphLocator(canvas),
        settled.query,
        settled.options,
        skipDecorations,
      );
  }, [settled, result, current, slideIndex]);

  useOfficeFindPainter(
    `${OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX}${ownerKey}:canvas`,
    anchor?.parentElement ?? null,
    resolve,
    find.revealNonce,
  );

  return <span ref={setAnchor} hidden aria-hidden="true" data-office-find-anchor="" />;
}
