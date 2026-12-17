import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  DOCX_COMMENT_BUBBLE_ESTIMATED_HEIGHT_PX,
  DOCX_COMMENT_BUBBLE_GAP_PX,
} from "../../constants";
import { layoutBubbles, type ChangeBar } from "./docxMarkupLayout";
import { measurePageMarkup, type ConnectorOrigin } from "./docxMarkupMeasure";
import type { DocxAnchorRun } from "./docxCommentAnchors";
import type { DocxCommentThread } from "./docxReviewModel";

export interface PlacedBubble {
  id: string;
  top: number;
  /** 连线在正文里的起点；没有正文锚点的批注没有。 */
  origin?: ConnectorOrigin;
}

export interface PageMarkupLayout {
  bars: ChangeBar[];
  bubbles: PlacedBubble[];
}

interface PageMarkupLayoutOptions {
  getPage: () => HTMLElement | null;
  enabled: boolean;
  zoom: number;
  /** 页面高度（未缩放 px）：气泡不排到页底以下。 */
  pageHeight: number;
  threads: readonly DocxCommentThread[];
  anchorRunByThread: ReadonlyMap<string, DocxAnchorRun>;
  includeOrphans: boolean;
  selectedId: string | null;
}

const EMPTY_LAYOUT: PageMarkupLayout = { bars: [], bubbles: [] };
/** 小于半像素的坐标抖动不触发重渲染，避免测量 → 渲染 → 测量循环。 */
const LAYOUT_EPSILON_PX = 0.5;

function near(a: number, b: number): boolean {
  return Math.abs(a - b) < LAYOUT_EPSILON_PX;
}

function sameOrigin(a: ConnectorOrigin | undefined, b: ConnectorOrigin | undefined): boolean {
  if (!a || !b) return a === b;
  return near(a.left, b.left) && near(a.bottom, b.bottom);
}

function sameLayout(a: PageMarkupLayout, b: PageMarkupLayout): boolean {
  return (
    a.bars.length === b.bars.length &&
    a.bubbles.length === b.bubbles.length &&
    a.bars.every(
      (bar, i) => near(bar.top, b.bars[i]!.top) && near(bar.height, b.bars[i]!.height),
    ) &&
    a.bubbles.every(
      (bubble, i) =>
        bubble.id === b.bubbles[i]!.id &&
        near(bubble.top, b.bubbles[i]!.top) &&
        sameOrigin(bubble.origin, b.bubbles[i]!.origin),
    )
  );
}

/**
 * 一页的页边标记布局：每次渲染后同步测量一次（第一次按估计高度放气泡，气泡挂上后
 * 再按真实高度重排，结果不变即停）；字体加载、换行变化等异步尺寸变化由 ResizeObserver
 * 捕获，并用 requestAnimationFrame 合并到每帧最多一次测量。
 */
export function usePageMarkupLayout(options: PageMarkupLayoutOptions) {
  const [layout, setLayout] = useState<PageMarkupLayout>(EMPTY_LAYOUT);
  const bubbleEls = useRef(new Map<string, HTMLElement>());
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const measure = useCallback(() => {
    const current = optionsRef.current;
    const page = current.getPage();
    if (!page || !current.enabled) {
      setLayout((prev) => (prev === EMPTY_LAYOUT ? prev : EMPTY_LAYOUT));
      return;
    }
    const measured = measurePageMarkup({
      page,
      zoom: current.zoom,
      threads: current.threads,
      anchorRunByThread: current.anchorRunByThread,
      includeOrphans: current.includeOrphans,
    });
    const positions = layoutBubbles(
      measured.anchors.map((anchor) => ({
        ...anchor,
        height:
          bubbleEls.current.get(anchor.id)?.offsetHeight || DOCX_COMMENT_BUBBLE_ESTIMATED_HEIGHT_PX,
      })),
      {
        gap: DOCX_COMMENT_BUBBLE_GAP_PX,
        maxBottom: current.pageHeight,
        activeId: current.selectedId,
      },
    );
    const next: PageMarkupLayout = {
      bars: measured.bars,
      bubbles: measured.anchors.map((anchor) => ({
        id: anchor.id,
        top: positions.get(anchor.id) ?? anchor.anchorTop,
        origin: measured.origins.get(anchor.id),
      })),
    };
    setLayout((prev) => (sameLayout(prev, next) ? prev : next));
  }, []);

  useLayoutEffect(() => {
    measure();
  });

  const { enabled, getPage } = options;
  useEffect(() => {
    const page = getPage();
    if (!enabled || !page || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(page);
    Array.from(page.children).forEach((child) => observer.observe(child));
    bubbleEls.current.forEach((el) => observer.observe(el));
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
    // layout 变化意味着气泡元素增减，需要重新挂观察。
  }, [enabled, getPage, layout, measure]);

  const registerBubble = useCallback((id: string, el: HTMLElement | null) => {
    if (el) bubbleEls.current.set(id, el);
    else bubbleEls.current.delete(id);
  }, []);

  return { layout, registerBubble };
}
