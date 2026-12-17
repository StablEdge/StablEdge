import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import {
  PANE_CLOSE_SLIDE_EASE,
  PANE_CLOSE_SLIDE_MS,
  PANE_SLIDING_ATTR,
  beginPaneSlide,
  endPaneSlide,
  shouldAnimatePaneSlide,
} from "../../stores/paneCloseSlideStore";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";

export type LeafVisibility = (leafId: WorkspaceLeafId) => boolean;
export type BranchSide = 0 | 1;
type SlideKind = "close" | "open";

interface SlideState {
  kind: SlideKind;
  side: BranchSide;
  /** 这一侧沿分割方向的像素尺寸（关闭前 / 打开后）；内容在滑动期间保持这个尺寸，不被挤压重排。 */
  size: number;
  /** from：停在起点的首帧；to：已开始滑动。分两帧才能让过渡有起点。 */
  stage: "from" | "to";
  /** 关闭前的可见性；滑出期间这一侧的子树照旧渲染，不会先塌掉内部的块。打开时不用。 */
  frozen: LeafVisibility | null;
}

const SLIDE_TRANSITION = `flex-basis ${PANE_CLOSE_SLIDE_MS}ms ${PANE_CLOSE_SLIDE_EASE}, opacity ${PANE_CLOSE_SLIDE_MS}ms ease`;
/** 内容贴住外侧边：槽位从内侧伸缩时，内容就整体从外侧滑入 / 滑出。 */
const ANCHOR_CLASS: Record<"row" | "column", Record<BranchSide, string>> = {
  row: { 0: "justify-end", 1: "justify-start" },
  column: { 0: "items-end", 1: "items-start" },
};

interface PaneCloseSlideParams {
  isRow: boolean;
  firstVisible: boolean;
  secondVisible: boolean;
  isVisible: LeafVisibility;
  slotRefs: readonly [RefObject<HTMLDivElement | null>, RefObject<HTMLDivElement | null>];
}

export interface PaneCloseSlide {
  closingSide: BranchSide | null;
  /** 正在滑入的一侧；另一侧在此期间铺满剩余空间，不按比例固定。 */
  openingSide: BranchSide | null;
  /** 某一侧在滑动时附加的槽位 class / style / 属性；不在滑动时为空。 */
  slotClass: (side: BranchSide) => string;
  slotStyle: (side: BranchSide) => CSSProperties | undefined;
  slotAttrs: (side: BranchSide) => Record<string, string>;
  innerStyle: (side: BranchSide) => CSSProperties | undefined;
  /** 交给这一侧子树的可见性：滑出的一侧用关闭前的快照。 */
  visibilityFor: (side: BranchSide) => LeafVisibility;
}

/** 某一侧在当前阶段的槽位尺寸与不透明度：关闭从原尺寸收到 0，打开从 0 展开到目标尺寸。 */
function slideFrame(slide: SlideState): { size: number; opacity: number } {
  const atStart = slide.stage === "from";
  const expanded = slide.kind === "close" ? atStart : !atStart;
  return { size: expanded ? slide.size : 0, opacity: expanded ? 1 : 0 };
}

/**
 * 某一侧变为隐藏。滑入已经开始（`to`）就原路收回：槽位从过渡当前所在的位置接着收到 0，
 * 内容仍按展开后的尺寸摆放；滑入还停在起点帧时它根本没露出来，直接藏起。
 */
function nextOnClose(
  current: SlideState | null,
  side: BranchSide,
  size: number,
  frozen: LeafVisibility,
): SlideState | null {
  if (current?.side === side && current.kind === "open") {
    return current.stage === "to" ? { ...current, kind: "close", frozen } : null;
  }
  return size > 0 && shouldAnimatePaneSlide()
    ? { kind: "close", side, size, stage: "from", frozen }
    : null;
}

/** 某一侧重新显示：滑出途中被打开同样原路展开回去，起点帧里则直接回到正常布局。 */
function nextOnOpen(current: SlideState | null, side: BranchSide, size: number) {
  if (current?.side === side && current.kind === "close") {
    return current.stage === "to" ? { ...current, kind: "open" as const, frozen: null } : null;
  }
  return size > 0 && shouldAnimatePaneSlide()
    ? { kind: "open" as const, side, size, stage: "from" as const, frozen: null }
    : null;
}

/**
 * 布局分支的显隐滑动。两侧都可见、其中一侧变为隐藏时，不立刻 `display:none`，而是把它的
 * flex-basis 从原尺寸收到 0（滑出）；一侧隐藏、重新显示时反过来从 0 展开到分配给它的尺寸
 * （滑入）。滑动期间内容固定成最终 / 原来的尺寸贴着外侧边移动，Monaco 这类按容器尺寸排版的
 * 内容不会逐帧重排；结束后撤掉固定尺寸，它们按实际尺寸再排一次。
 * 用户要求减少动效或开了低图形模式时直接切换（见 {@link shouldAnimatePaneSlide}）。
 */
export function usePaneCloseSlide({
  isRow,
  firstVisible,
  secondVisible,
  isVisible,
  slotRefs,
}: PaneCloseSlideParams): PaneCloseSlide {
  const [slide, setSlide] = useState<SlideState | null>(null);
  const sizesRef = useRef<[number, number]>([0, 0]);
  const prevRef = useRef({ first: firstVisible, second: secondVisible, isVisible });

  // 两侧都在时持续记下尺寸：可见性翻转那一刻 DOM 已经藏起来，量不到了。
  useLayoutEffect(() => {
    const [first, second] = [slotRefs[0].current, slotRefs[1].current];
    if (!firstVisible || !secondVisible || !first || !second) return;
    const read = () => {
      const a = first.getBoundingClientRect();
      const b = second.getBoundingClientRect();
      const sizes: [number, number] = isRow ? [a.width, b.width] : [a.height, b.height];
      if (sizes[0] > 0 && sizes[1] > 0) sizesRef.current = sizes;
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(first);
    observer.observe(second);
    return () => observer.disconnect();
  }, [firstVisible, secondVisible, isRow, slotRefs]);

  useLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { first: firstVisible, second: secondVisible, isVisible };
    const closedSide: BranchSide | null =
      prev.first && prev.second && firstVisible !== secondVisible ? (firstVisible ? 1 : 0) : null;
    if (closedSide !== null) {
      const size = sizesRef.current[closedSide];
      setSlide((current) => nextOnClose(current, closedSide, size, prev.isVisible));
      return;
    }
    const openedSide: BranchSide | null =
      prev.first !== prev.second && firstVisible && secondVisible ? (prev.first ? 1 : 0) : null;
    if (openedSide !== null) {
      // 布局已按比例摆好（还没上屏）：量出这一侧最终的尺寸，从 0 展开到它。
      const rect = slotRefs[openedSide].current?.getBoundingClientRect();
      const size = rect ? (isRow ? rect.width : rect.height) : 0;
      setSlide((current) => nextOnOpen(current, openedSide, size));
      return;
    }
    // 滑出途中又被打开、滑入途中又被关上：直接回到正常布局。
    setSlide((current) => {
      if (!current) return current;
      const shown = current.side === 0 ? firstVisible : secondVisible;
      return shown === (current.kind === "close") ? null : current;
    });
  }, [firstVisible, secondVisible, isVisible, isRow, slotRefs]);

  const stage = slide?.stage ?? null;
  const kind = slide?.kind ?? null;
  // 中途反向（滑入改滑出或反之）时 kind 变了、stage 仍是 to：重新计时，等反向过渡走完。
  useEffect(() => {
    if (stage === null) return;
    if (stage === "from") {
      let inner = 0;
      const outer = requestAnimationFrame(() => {
        inner = requestAnimationFrame(() =>
          setSlide((current) => (current ? { ...current, stage: "to" } : current)),
        );
      });
      return () => {
        cancelAnimationFrame(outer);
        cancelAnimationFrame(inner);
      };
    }
    const timer = window.setTimeout(() => setSlide(null), PANE_CLOSE_SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [stage, kind]);

  const sliding = slide !== null;
  useEffect(() => {
    if (!sliding) return;
    beginPaneSlide();
    return endPaneSlide;
  }, [sliding]);

  const active = (side: BranchSide): SlideState | null => (slide?.side === side ? slide : null);
  return {
    closingSide: slide?.kind === "close" ? slide.side : null,
    openingSide: slide?.kind === "open" ? slide.side : null,
    slotClass: (side) => (active(side) ? ANCHOR_CLASS[isRow ? "row" : "column"][side] : ""),
    slotStyle: (side) => {
      const current = active(side);
      if (!current) return undefined;
      const frame = slideFrame(current);
      // 起点帧不能带过渡：打开那一刻为了量尺寸已按最终比例排过一次版，带着过渡把它改成 0
      // 会从「已展开」开始往回收，两帧后再展开时几乎原地不动——看上去就是直接弹出来。
      const transition = current.stage === "to" ? SLIDE_TRANSITION : "none";
      return { flex: `0 0 ${frame.size}px`, opacity: frame.opacity, transition };
    },
    slotAttrs: (side): Record<string, string> => (active(side) ? { [PANE_SLIDING_ATTR]: "" } : {}),
    innerStyle: (side) => {
      const current = active(side);
      if (!current) return undefined;
      return isRow ? { width: current.size, flex: "none" } : { height: current.size };
    },
    visibilityFor: (side) => active(side)?.frozen ?? isVisible,
  };
}
